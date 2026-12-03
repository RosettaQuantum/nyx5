// Nyx5/1 — SEMBRAR POR EL RIEL MCP (NX-RED-8, 3-dic-2026).
//
// El sembrador del riel A2A (`sembrar-descubrimiento.mjs`) le pasa un DOMINIO a la casa y la casa
// mira las dos rutas que la spec publica. Acá no hay ruta que mirar: un servidor MCP no publica
// documento, así que lo que se le pasa es el ENDPOINT QUE SU DUEÑO DECLARÓ en el registro oficial.
// Por eso este sembrador lee el registro él mismo en vez de recibir un padrón de dominios: el
// padrón perdería justo el dato que el riel necesita.
//
// LA CASA ES LA ÚNICA QUE SALE A LA RED AJENA, igual que en el riel viejo: esto hace
// `POST /admin/descubrir` con `rail: "mcp"` uno por uno, y el robots, la espera por dominio y el
// almacén viven allá. Este archivo es un lector de registro y un contador, nada más.
//
// Y LA CIFRA SE LEE DE LA CASA, ANTES Y DESPUÉS. El `found` de las respuestas NO es D: una entrada
// que ya estaba se cuenta como hallada y no suma una fila. D sale de `GET /descubiertos?rail=mcp`.
//
//   node scripts/sembrar-mcp.mjs --paginas 5 --seco      # lista lo que haría y no manda nada
//   node scripts/sembrar-mcp.mjs --paginas 20 --tope 300
//
// `NYX5_ADMIN_TOKEN` o `CHASQUI_ADMIN_TOKEN` en el entorno (los dos, igual que el sembrador del
// riel A2A: el `.env` de esta casa lleva el segundo). Vive en el `.env` gitignored, nunca en el chat.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTROS, UA, endpointsMcpDe, hostDeUrl } from './fuente-de-registros.mjs';

export const PAUSA_MS = 1200;
export const ESTADO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'siembra-mcp.json');
// `aplazado` existe porque la primera pasada de 400 contó 42 pares bajo `sin-servidor` cuya razón
// era `espera_por_dominio`: la espera de una hora POR DOMINIO es NUESTRO freno, no un veredicto
// sobre el otro. A esos nunca se les preguntó, así que llamarlos «sin servidor» entrega menos
// rendimiento del que el riel tiene, y encima los dejaba muertos para siempre en el mapa de
// reanudación. Un aplazado NO se persiste: vuelve a la cola en la próxima pasada.
// (Las razones `robots_5xx` son del servidor ajeno, no nuestras, y quedan donde estaban: un
// reintento ahí es una petición nueva a algo que está caído, y eso se decide aparte.)
// `con-credencial` por la MISMA razón que `aplazado`, y es la medición más grande que estaba mal
// rotulada: un 401 o un 403 del endpoint PRUEBA que ahí hay un servidor MCP. Lo único que dice es
// que pide cuenta antes de hablar. Medido el 3-dic sobre 738 pares: 298 son esto, el **40,4%** de
// todo lo probado. Meterlos en `sin-servidor` afirma «ahí no hay nada» de la mayor población
// medida, y borra el único número que importa para la estrategia: el tamaño del mercado que se
// cierra con una cuenta. No son descubiertas —no hay tarjeta que leer, y el riel exige nombre
// legible y al menos una herramienta— pero tampoco son ausencia.
export const RESULTADOS = ['alcanzado', 'con-credencial', 'aplazado', 'sin-servidor', 'no-salio'];
export const APLAZADAS = ['espera_por_dominio'];
// La lista EXACTA de las dos razones que emite la casa (`riel-mcp.js`), no un patrón. El `code` de
// un error JSON-RPC ajeno entra en la razón (`initialize_error:${code}`) y la spec dice que es un
// número, pero un servidor hostil manda lo que quiera: con un patrón flojo, ese servidor se cuenta
// a sí mismo dentro del «mercado que pide cuenta», o sea un número de estrategia escrito por el
// medido. Y falla al lado seguro: si la casa agrega un código nuevo y nadie actualiza esta lista,
// cae en `sin-servidor` y la población se SUBESTIMA, que es el error que no engaña a nadie.
export const CON_CREDENCIAL = ['necesita_credencial:http_401', 'necesita_credencial:http_403'];

/** Lo que se anota de una respuesta de la casa. Nunca el texto que escribió el otro lado. */
export function anotar(j, estado) {
  if (estado !== 200) return { estado: 'no-salio', code: estado };
  if (Array.isArray(j?.found) && j.found.length) return { estado: 'alcanzado', herramientas: j.found[0].tools?.length ?? 0 };
  const razon = String(j?.skipped?.[0]?.reason || 'sin_razon').slice(0, 120);
  if (APLAZADAS.includes(razon)) return { estado: 'aplazado', razon };
  // Se queda anotado, al contrario del aplazado: reintentar no va a conseguir la credencial, y
  // volver a golpear a diario el servidor de alguien que ya dijo 401 no es cortesía.
  if (CON_CREDENCIAL.includes(razon)) return { estado: 'con-credencial', razon };
  return { estado: 'sin-servidor', razon };
}

/** La línea del resumen, armada DESDE `RESULTADOS`: nadie escribe una clave a mano. */
export function lineaDeResumen(r) {
  return `por resultado: ${RESULTADOS.map((k) => `${k}=${r?.[k] ?? 0}`).join(' · ')}`;
}

/**
 * Los pares {domain, endpoint} que el registro declara, sin repetir y descartando lo que no es un
 * host público. Un endpoint cuyo host NO es el dominio de la entrada se queda igual: el riel lo
 * rechaza allá, y filtrarlo acá en silencio escondería cuántos vienen así.
 */
export function paresDe(lote) {
  const out = [];
  const vistos = new Set();
  for (const it of lote) {
    for (const e of endpointsMcpDe(it)) {
      const host = hostDeUrl(e.url);
      if (!host) continue;
      const clave = `${host}|${e.url}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      out.push({ domain: host, endpoint: e.url, type: e.type, name: e.name });
    }
  }
  return out;
}

export async function leerD(casa, { fetchImpl = globalThis.fetch } = {}) {
  const r = await fetchImpl(`${casa}/descubiertos?rail=mcp&limit=1`);
  if (!r.ok) throw new Error(`/descubiertos dio ${r.status}`);
  const j = await r.json();
  // La ruta se DECLARA descubierta. Si dejara de hacerlo estaríamos leyendo otra cosa.
  if (j.class !== 'descubierto') throw new Error(`la ruta no se declara descubierta: ${j.class}`);
  return j.total ?? 0;
}

export async function sembrarUno({ domain, endpoint }, { casa, token, fetchImpl = globalThis.fetch } = {}) {
  const r = await fetchImpl(`${casa}/admin/descubrir`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'user-agent': UA },
    body: JSON.stringify({ rail: 'mcp', domain, endpoint }),
  });
  let j = null;
  try { j = await r.json(); } catch { /* una respuesta sin json es un no-salio con su código */ }
  return anotar(j, r.status);
}

// Al leer el estado se SACAN los aplazados, incluidos los 42 que la primera pasada guardó con la
// etiqueta vieja (`sin-servidor` + razón `espera_por_dominio`). Así se arregla solo, sin un paso
// manual que alguien tendría que recordar.
export const leerEstado = (ruta = ESTADO) => {
  let e;
  try { e = JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return { cursor: null, hechos: {} }; }
  const hechos = {};
  for (const [k, v] of Object.entries(e.hechos || {})) {
    if (v?.estado === 'aplazado' || APLAZADAS.includes(v?.razon)) continue;   // vuelven a la cola
    // Y se re-rotulan los 298 que la primera pasada guardó como `sin-servidor` teniendo razón de
    // credencial. No cambia a quién se le pregunta —a éstos no se les vuelve a preguntar— pero el
    // archivo deja de afirmar «ahí no hay nada» de un servidor que contestó 401.
    hechos[k] = CON_CREDENCIAL.includes(v?.razon) ? { ...v, estado: 'con-credencial' } : v;
  }
  return { ...e, hechos };
};
/**
 * Cuántas mediciones DE VERDAD hay en un estado. `aplazado` no cuenta: es nuestro propio freno por
 * dominio, no una respuesta de nadie, y `leerEstado` lo saca a propósito para que vuelva a la cola.
 */
export const medidos = (e) => Object.values(e?.hechos || {}).filter((v) => v?.estado && v.estado !== 'aplazado').length;

/**
 * Escribir el estado NO puede perder mediciones, y el guard existe porque ya se perdieron.
 *
 * Qué pasó el 3-dic-2026: `gh pr merge --squash --delete-branch` cambió de rama en medio del
 * trabajo, y al pasar a `main` git dejó en el disco la versión VIEJA de este archivo —1.618 pares—
 * encima de la de 2.029 que acababa de medirse. La pasada siguiente leyó esa versión vieja, probó
 * 412 pares más y escribió 2.030: los contadores fueron PARA ATRÁS (637 alcanzados a 512) sin un
 * solo error, y el log de la pasada se veía perfecto. Las mediciones se recuperaron del commit que
 * sí se había empujado, pero sólo porque se miraron los números y no el log.
 *
 * Así que esto falla CERRADO: si lo que se va a escribir tiene menos mediciones reales que lo que
 * hay en el disco, no se escribe. Deja el archivo intacto y devuelve la razón, que es lo que
 * corresponde cuando lo que está en duda es si el que escribe sabe lo que ya se midió.
 */
export function escribirEstado(e, ruta = ESTADO, { forzar = false } = {}) {
  if (!forzar) {
    let previo = null;
    try { previo = JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { /* no había archivo: nada que perder */ }
    if (previo) {
      const antes = medidos(previo), ahora = medidos(e);
      if (ahora < antes) {
        return { ok: false, razon: `no se escribe: el estado nuevo tiene ${ahora} mediciones y el del disco ${antes}. `
          + 'Alguien cambió el archivo por debajo (un cambio de rama, otra pasada) y escribir borraría '
          + `${antes - ahora}. Reconciliá a mano antes de seguir.`, antes, ahora };
      }
    }
  }
  fs.writeFileSync(ruta, `${JSON.stringify(e, null, 2)}\n`);
  return { ok: true, medidos: medidos(e) };
}

// ---------- la línea de comandos ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const num = (n, d) => Number((a[a.indexOf(n) + 1] || '').trim()) || d;
  const casa = (a.includes('--casa') ? a[a.indexOf('--casa') + 1] : 'https://nyx5.com').replace(/\/$/, '');
  const paginas = num('--paginas', 20);
  const tope = num('--tope', 300);
  const seco = a.includes('--seco');
  const token = process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN || '';
  if (!seco && !token) { console.error('falta NYX5_ADMIN_TOKEN en el entorno'); process.exit(1); }

  const reg = REGISTROS.find((r) => r.id === 'mcp-oficial');
  const estado = leerEstado();
  const hechos = new Set(Object.keys(estado.hechos || {}));
  const pares = [];
  let cursor = estado.cursor, p = 0;
  while (p < paginas && pares.length < tope) {
    const u = new URL(reg.url);
    u.searchParams.set('limit', '100');
    if (cursor) u.searchParams.set('cursor', cursor);
    const r = await fetch(u.toString(), { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (!r.ok) { console.error(`  ? registro p${p + 1}: HTTP ${r.status}`); break; }
    const j = await r.json();
    const lote = reg.lote(j);
    p++;
    for (const par of paresDe(lote)) if (!hechos.has(`${par.domain}|${par.endpoint}`)) pares.push(par);
    const prox = reg.cursor(j);
    if (!prox || !lote.length) break;
    cursor = prox;
  }
  const lote = pares.slice(0, tope);
  const dAntes = seco ? null : await leerD(casa);
  console.log(`SEMBRAR MCP — casa ${casa} · ${p} páginas del registro · ${pares.length} pares nuevos · esta pasada ${lote.length}${seco ? ' (SECO)' : ` · D(mcp) antes: ${dAntes}`}`);
  if (seco) { for (const x of lote) console.log(`  ${x.domain} -> ${x.endpoint}${x.type ? ` [${x.type}]` : ''}`); process.exit(0); }

  const resumen = {};
  for (const k of RESULTADOS) resumen[k] = 0;
  for (let i = 0; i < lote.length; i++) {
    const x = lote[i];
    let nota;
    try { nota = await sembrarUno(x, { casa, token }); } catch (e) { nota = { estado: 'no-salio', code: null, razon: `excepcion:${e.name || 'error'}` }; }
    // Se anota todo, aplazados incluidos: el que los saca de la cola es `leerEstado`, y un SEGUNDO
    // mecanismo aquí no se podría probar (este bloque es la CLI, no se importa) y además sobra —
    // una mutación que lo borre pasa muda. Un filtro, un lugar.
    estado.hechos[`${x.domain}|${x.endpoint}`] = { ...nota, cuando: new Date().toISOString() };
    resumen[nota.estado] = (resumen[nota.estado] || 0) + 1;
    const marca = nota.estado === 'alcanzado' ? `SI  ${x.domain} -> alcanzado (${nota.herramientas} herramientas)` : `    ${x.domain} -> ${nota.estado}${nota.razon ? ` (${nota.razon})` : ''}${nota.code ? ` [${nota.code}]` : ''}`;
    console.log(`  ${marca}`);
    if (i < lote.length - 1) await new Promise((s) => setTimeout(s, PAUSA_MS));
  }
  estado.cursor = cursor;
  // Si el guard se niega, la pasada NO se anuncia como si hubiera quedado guardada: se dice en voz
  // alta y se sale con código distinto de cero. Un «listo» con el archivo sin escribir es
  // exactamente la clase de aviso que hizo falta mirar los números para desmentir.
  const guardado = escribirEstado(estado);
  if (!guardado.ok) {
    console.error(`\nESTADO NO GUARDADO. ${guardado.razon}`);
    console.error(`Las ${lote.length} mediciones de esta pasada están en el log y NO en el archivo.`);
    process.exitCode = 1;
  }
  const dDespues = await leerD(casa);
  console.log(`\n${lineaDeResumen(resumen)}`);
  console.log(`D(mcp) después: ${dDespues} (+${dDespues - dAntes})`);
  console.log(`quedan sin probar en lo leído: ${Math.max(0, pares.length - lote.length)}`);
}
