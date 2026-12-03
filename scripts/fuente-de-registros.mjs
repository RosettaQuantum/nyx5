#!/usr/bin/env node
// Nyx5/1 — FUENTE DE REGISTROS (NX-RED-6): los hosts que un REGISTRO publica, no un repositorio.
//
// POR QUÉ EXISTE, medido el 3-dic-2026. La fuente de GitHub quedó agotada dos veces (8 anclas →
// padrón 620, 0 pendientes; 4 anclas nuevas → +300 candidatos y sólo +21 descubiertas, 1 de cada
// 14). Y la hipótesis que yo tenía para reemplazarla era FALSA: medí 34 archivos
// `/.well-known/ai-catalog.json` reales y traen **21 entradas A2A entre todos, 19 hosts**, casi
// siempre el dominio del propio catálogo. El `ai-catalog.json` NO lista agentes ajenos: es una
// autodeclaración, un host por archivo, igual que la tarjeta.
//
// Lo que sí lista a terceros es el **registro oficial de MCP**: 20.000 servidores recorridos (tope
// de la medición, no el final), 17.377 con endpoint HTTP real y **6.051 hosts distintos**, de los
// cuales sólo 92 en plataformas efímeras.
//
// LA TRAMPA, Y ES LA MISMA QUE YA NOS COSTÓ UNA TARDE. Ese registro es de **MCP**, no de A2A. Un
// host de acá es una HIPÓTESIS de que además publique tarjeta A2A, y nada más. Medido sobre una
// muestra de 120 hosts: **13 la publican (10,8%)** — y la muestra está sesgada (los primeros 120
// alfabéticamente, cargados de `*.ai`), así que 10,8% es un TECHO, no un promedio. Por eso:
//
//   - Un `sin-tarjeta` de esta fuente es el resultado NORMAL, no un fallo del sistema. Se marca con
//     `fuente: 'registro-mcp'` para que el que lea el padrón mañana no crea que el sembrador se
//     rompió al ver nueve de cada diez sin tarjeta.
//   - **No se le habla MCP a nadie.** Hablarle el protocolo que el host declara, sin que esta casa
//     tenga un riel MCP construido y probado, es adivinar el protocolo de un tercero: el mismo error
//     que ya rechazamos con `openagreements.org`, cuyo «endpoint A2A» era un servidor MCP.
//   - Esta pieza **sólo entrega candidatos**. La única que sale a la red ajena sigue siendo la casa,
//     por `POST /admin/descubrir`: así el robots, el User-Agent y la pasada por dominio por hora
//     valen igual venga la llamada de donde venga.
//
// EL CURSOR SE GUARDA. El registro pagina por cursor y crece; si cada pasada volviera a empezar en
// la primera página, la segunda pasada gastaría el mismo recorrido para traer los mismos hosts. El
// cursor vive en el padrón (`registros[<id>].cursor`) y la pasada siguiente sigue donde quedó.
//
// USO
//   node scripts/fuente-de-registros.mjs --paginas 20
//   node scripts/fuente-de-registros.mjs --paginas 5 --seco     # no escribe el padrón
//   node scripts/fuente-de-registros.mjs --desde-cero           # ignora el cursor guardado

import fs from 'node:fs';
import { PADRON, leerPadron, fundir, hostDeEvidencia } from './fuente-de-dominios.mjs';

export const UA = 'nyx5-census/1.0 (+https://nyx5.com)';

// Un registro es: de dónde se lee, cómo se saca la lista, y de dónde salen los hosts de una entrada.
// Se declara así —y no con un `if` por registro— para que agregar uno sea agregar datos.
export const REGISTROS = [
  {
    id: 'mcp-oficial',
    url: 'https://registry.modelcontextprotocol.io/v0/servers',
    // El registro oficial de MCP (schema `2025-12-11`). `remotes[].url` es el endpoint HTTP real;
    // `websiteUrl` es el sitio del dueño y también es un host que él publicó como suyo.
    lote: (j) => j?.servers || [],
    cursor: (j) => j?.metadata?.nextCursor || null,
    urls: (it) => {
      const s = it?.server || {};
      const out = endpointsMcpDe(it).map((e) => e.url);
      if (typeof s.websiteUrl === 'string') out.push(s.websiteUrl);
      return out;
    },
  },
];

/**
 * Los endpoints MCP que el DUEÑO declara en una entrada del registro, con su tipo y su nombre.
 *
 * Existe porque el riel MCP (NX-RED-8) necesita el ENDPOINT, no el host: ese riel no adivina
 * rutas, así que `urls` —que devuelve hosts para el padrón— no le sirve. Y vive acá, en el mismo
 * archivo que conoce el esquema del registro, en vez de en el sembrador: dos lectores del mismo
 * `remotes[]` en dos archivos es la forma de que uno se quede atrás cuando el registro cambie.
 * `urls` lo usa, así que hay UN solo lector de `remotes`.
 */
export function endpointsMcpDe(it) {
  const s = it?.server || {};
  const nombre = typeof s.name === 'string' ? s.name : null;
  const out = [];
  for (const r of s.remotes || []) {
    if (typeof r?.url !== 'string') continue;
    out.push({ url: r.url, type: typeof r?.type === 'string' ? r.type : null, name: nombre });
  }
  return out;
}

/** El host de una URL, con la MISMA higiene que la fuente de GitHub (un solo juez de dominios). */
export function hostDeUrl(u) {
  let h = null;
  try { h = new URL(String(u)).hostname; } catch { return null; }
  return hostDeEvidencia(h).host;
}

/**
 * Una pasada por un registro. `fetchImpl` se inyecta para poder probar la paginación, el corte y el
 * cursor sin tocar la red.
 */
export async function recorrer(reg, { paginas = 20, cursor = null, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const candidatos = new Map();
  let entradas = 0, sinUrl = 0, descartados = 0, p = 0, siguiente = cursor, fallas = 0;
  const suma = (dominio, evidencia) => {
    const e = candidatos.get(dominio) || { fuentes: [], evidencias: [] };
    const f = `registro-${reg.id}`;
    if (!e.fuentes.includes(f)) e.fuentes.push(f);
    if (evidencia && !e.evidencias.includes(evidencia)) e.evidencias.push(evidencia);
    candidatos.set(dominio, e);
  };
  while (p < paginas) {
    const u = new URL(reg.url);
    u.searchParams.set('limit', '100');
    if (siguiente) u.searchParams.set('cursor', siguiente);
    let j = null;
    try {
      const r = await fetchImpl(u.toString(), { headers: { 'user-agent': UA, accept: 'application/json' } });
      if (!r.ok) { fallas++; log(`  ? ${reg.id} p${p + 1}: HTTP ${r.status}`); break; }
      j = await r.json();
    } catch (e) { fallas++; log(`  ? ${reg.id} p${p + 1}: ${e.message}`); break; }
    const lote = reg.lote(j);
    p++;
    log(`  ${reg.id} p${p}: ${lote.length} entradas`);
    for (const it of lote) {
      entradas++;
      const urls = reg.urls(it) || [];
      if (!urls.length) { sinUrl++; continue; }
      let alguno = false;
      for (const u2 of urls) {
        const h = hostDeUrl(u2);
        if (!h) { descartados++; continue; }
        alguno = true;
        suma(h, reg.url);
      }
      if (!alguno) sinUrl++;
    }
    const prox = reg.cursor(j);
    // Si no hay página siguiente, o el lote vino vacío, la pasada termina y el cursor NO avanza: se
    // queda en el último que SÍ se usó. Así una pasada posterior re-lee desde ahí y recoge lo que el
    // registro haya agregado desde entonces. Releer es barato; saltarse entradas que nunca se
    // leyeron, no — y un lote vacío con cursor nuevo es justo la forma de saltárselas en silencio.
    if (!prox || !lote.length) break;
    siguiente = prox;
  }
  return { candidatos, entradas, sinUrl, descartados, paginas: p, cursor: siguiente, fallas };
}

// ---------- la línea de comandos ----------
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const paginas = Number((a[a.indexOf('--paginas') + 1] || '').trim()) || 20;
  const seco = a.includes('--seco');
  const desdeCero = a.includes('--desde-cero');
  console.log(`FUENTE DE REGISTROS · ${paginas} página(s) por registro${seco ? ' · seco' : ''}${desdeCero ? ' · desde cero' : ''}`);

  const padron = leerPadron();
  padron.registros = padron.registros || {};
  const antes = Object.keys(padron.dominios).length;
  let nuevos = 0, entradas = 0;

  for (const reg of REGISTROS) {
    const guardado = desdeCero ? null : (padron.registros[reg.id]?.cursor || null);
    if (guardado) console.log(`  (sigue donde quedó: ${guardado})`);
    const r = await recorrer(reg, { paginas, cursor: guardado, log: (m) => console.log(m) });
    entradas += r.entradas;
    nuevos += fundir(padron, r.candidatos);
    padron.registros[reg.id] = { cursor: r.cursor, visto: new Date().toISOString(), paginas: (padron.registros[reg.id]?.paginas || 0) + r.paginas };
    console.log(`  ${reg.id}: ${r.entradas} entradas · ${r.candidatos.size} hosts · sin url ${r.sinUrl} · descartados ${r.descartados}${r.fallas ? ` · fallas ${r.fallas}` : ''}`);
  }

  if (!seco) {
    padron.actualizado = new Date().toISOString();
    fs.writeFileSync(PADRON, `${JSON.stringify(padron, null, 2)}\n`);
  }
  const estados = {};
  for (const e of Object.values(padron.dominios)) estados[e.estado] = (estados[e.estado] || 0) + 1;
  console.log('');
  console.log(`entradas leídas: ${entradas}`);
  console.log(`padrón: ${antes} -> ${Object.keys(padron.dominios).length} (${nuevos} nuevos)`);
  console.log(`por estado: ${Object.entries(estados).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  console.log('');
  console.log('OJO: este registro es de MCP. Lo medido es que ~1 de cada 10 de esos hosts publica');
  console.log('ADEMÁS tarjeta A2A, así que un `sin-tarjeta` acá es lo normal y no un fallo.');
}
