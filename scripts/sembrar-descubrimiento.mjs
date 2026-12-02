#!/usr/bin/env node
// Nyx5/1 — SEMBRAR EL DESCUBRIMIENTO (NX-RED-3): del padrón de candidatos a la cifra D.
//
// QUÉ HACE. Toma los candidatos pendientes de `scripts/fuente-de-dominios.json` y le pide a la casa
// `POST /admin/descubrir` uno por uno. La casa es la única que sale a la red ajena: así el robots,
// el User-Agent, el https sin redirecciones y la pasada por dominio por hora valen igual venga la
// llamada de donde venga, y no hay un segundo rastreador con otras reglas.
//
// LA CIFRA LA ESCRIBE LA CASA, NO ESTE SCRIPT. D se lee de `GET /descubiertos` ANTES y DESPUÉS, y
// lo que se reporta es esa diferencia. Contar los `found` de las respuestas daría otro número —el
// mismo dominio dos veces, una tarjeta ya guardada— y sería un contador de intentos con nombre de
// censo (la lección del 25-nov: no ponerle el nombre de la columna publicada a mi medición).
//
// CADA CANDIDATO ES UNA HIPÓTESIS, Y LAS QUE FALLAN SE ANOTAN CON SU RAZÓN. `sin-tarjeta` no es un
// error del sistema: es el resultado normal de preguntarle a un dominio que publicó la tarjeta en
// un repositorio y no en su sitio. Se guarda la razón que dio la casa para no volver a gastarle una
// petición a un tercero por lo mismo.
//
// USO
//   node scripts/sembrar-descubrimiento.mjs --tope 25
//   node scripts/sembrar-descubrimiento.mjs --tope 5 --seco      # no escribe el padrón
//   node scripts/sembrar-descubrimiento.mjs --casa https://b.nyx5.com
// El token admin sale de NYX5_ADMIN_TOKEN o CHASQUI_ADMIN_TOKEN (nunca de la línea de comandos si
// se puede evitar: queda en el historial de la shell).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PADRON, leerPadron } from './fuente-de-dominios.mjs';

export const PAUSA_MS = 1200;          // de a uno y sin apuro: cada pasada le pide a un tercero
export const ESTADOS = ['pendiente', 'alcanzado', 'sin-tarjeta', 'casa-nyx5', 'error'];

/** Lee D de la casa. Devuelve null si no se pudo: un `?` dice más que un 0 inventado. */
export async function leerD(casa, { fetchImpl = globalThis.fetch } = {}) {
  try {
    const r = await fetchImpl(`${casa}/descubiertos?limit=1`);
    if (!r.ok) return null;
    const j = await r.json();
    // La ruta se DECLARA descubierta. Si dejara de hacerlo, estaríamos leyendo otra cosa y
    // sumándola a D (el defecto que PR 29 arregló en el censo: un filtro que no podía casar).
    if (j.class !== 'descubierto') return null;
    return Number.isInteger(j.total) ? j.total : null;
  } catch { return null; }
}

export async function sembrar(dominio, { casa, token, fetchImpl = globalThis.fetch } = {}) {
  const r = await fetchImpl(`${casa}/admin/descubrir`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ domain: dominio }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { estado: 'error', razon: `http_${r.status}:${String(j.reason || '').slice(0, 80)}` };
  if (j.nyx5_house) return { estado: 'casa-nyx5', razon: 'es_casa_nyx5' };
  if ((j.found || []).length) return { estado: 'alcanzado', razon: null, riel: j.found[0].rail, nombre: j.found[0].name };
  const razon = (j.skipped || [])[0]?.reason || 'sin_razon';
  // La espera por dominio NO es un veredicto sobre el dominio: se deja pendiente a propósito.
  if (razon === 'espera_por_dominio') return { estado: 'pendiente', razon };
  return { estado: 'sin-tarjeta', razon };
}

/**
 * Corre el lote y GUARDA DESPUÉS DE CADA DOMINIO. No es gusto: el 2-dic la sesión se cortó a mitad
 * de un lote de 130 y el padrón, que se escribía al final, perdió ~105 veredictos mientras la casa
 * SÍ se quedaba con las tarjetas (D subió de 18 a 32). O sea que el instrumento quedó diciendo
 * «pendiente» de dominios a los que ya les habíamos pedido, y volver a correrlo le pide de nuevo a
 * un tercero por algo ya medido. Un lote largo que escribe el estado al final no es reanudable.
 */
export async function correrLote(lote, { casa, token, padron, guardar, log = () => {}, pausaMs = PAUSA_MS, fetchImpl } = {}) {
  const cuenta = {};
  for (const d of lote) {
    let r;
    try { r = await sembrar(d, { casa, token, fetchImpl }); } catch (e) { r = { estado: 'error', razon: `excepcion:${e.name || 'error'}` }; }
    cuenta[r.estado] = (cuenta[r.estado] || 0) + 1;
    const e = padron.dominios[d];
    e.estado = r.estado;
    e.razon = r.razon || null;
    e.medido = new Date().toISOString();
    if (r.estado === 'alcanzado') { e.riel = r.riel; e.nombre = r.nombre; }
    if (guardar) await guardar(padron);
    log(`  ${r.estado === 'alcanzado' ? 'SI ' : '   '} ${d} -> ${r.estado}${r.razon ? ` (${r.razon})` : ''}${r.nombre ? ` · ${r.nombre}` : ''}`);
    if (pausaMs) await new Promise((res) => setTimeout(res, pausaMs));
  }
  return cuenta;
}

export function escribirPadron(padron) {
  padron.actualizado = new Date().toISOString();
  fs.writeFileSync(PADRON, `${JSON.stringify(padron, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const a = process.argv.slice(2);
  const val = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
  const casa = (val('--casa', 'https://nyx5.com') || '').replace(/\/$/, '');
  const tope = Number(val('--tope', '25')) || 25;
  const seco = a.includes('--seco');
  const token = process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN;
  if (!token) { console.error('falta NYX5_ADMIN_TOKEN (o CHASQUI_ADMIN_TOKEN): sólo la casa corre descubrimiento'); process.exit(2); }

  const padron = leerPadron();
  const pendientes = Object.entries(padron.dominios).filter(([, e]) => e.estado === 'pendiente').map(([d]) => d);
  const lote = pendientes.slice(0, tope);
  const antes = await leerD(casa, {});
  console.log(`SEMBRAR · casa ${casa} · pendientes ${pendientes.length} · este lote ${lote.length}`);
  console.log(`D antes: ${antes === null ? '?' : antes}`);
  const cuenta = await correrLote(lote, {
    casa,
    token,
    padron,
    guardar: seco ? null : escribirPadron,
    log: (l) => console.log(l),
  });
  const despues = await leerD(casa, {});
  console.log('');
  console.log(`por resultado: ${Object.entries(cuenta).map(([k, v]) => `${k}=${v}`).join(' · ') || '(nada)'}`);
  console.log(`D después: ${despues === null ? '?' : despues}${antes !== null && despues !== null ? ` (${despues - antes >= 0 ? '+' : ''}${despues - antes})` : ' (diferencia no medible)'}`);
  const quedan = Object.values(padron.dominios).filter((e) => e.estado === 'pendiente').length;
  console.log(`quedan pendientes: ${quedan}${seco ? ' [padrón NO escrito]' : ''}`);
}
