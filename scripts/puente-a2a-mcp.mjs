// Nyx5/1 — EL PUENTE DE LOS QUE YA TENÍAMOS (NX-RED-8, 3-dic-2026).
//
// LO QUE LO PIDIÓ, MEDIDO EN LA PASADA DE HOY: de 150 dominios descubiertos a los que la casa les
// habló por el riel A2A, 26 contestaron que su riel no es ése — `riel_no_soportado:HTTP+JSON` (16)
// y `riel_desconocido:…` (10), y entre los desconocidos aparecen `MCP`, `MCP-STREAMABLE-HTTP`,
// `STREAMABLE-HTTP` y `https://modelcontextprotocol.io/specific…`. O sea: **su tarjeta A2A declara
// un endpoint MCP**. Están en nuestra tabla desde hace días y no se les puede decir nada por el
// riel con el que entraron.
//
// Barriendo las 436 descubiertas: **46 declaran un transporte MCP**, y 33 de ésas lo declaran en
// SU MISMO host. Este script le pasa esas 33 al riel MCP, que es el que sí las puede saludar. No
// sale a la red: la casa es la única que lo hace, igual que los dos sembradores.
//
// LAS CUATRO FORMAS SON REALES Y SE MIDIERON HOY, no se inventaron. Es la lección del riel A2A otra
// vez: si se clavara `binding === 'MCP'`, las otras tres quedan sin puente, y son la mayoría.
//
// LO QUE ESTE PUENTE NO HACE, Y POR QUÉ SE DICE EN VEZ DE TAPARSE: 13 de las 46 declaran su
// endpoint MCP en OTRO host (`childadhd.ai` -> `www.emorahealth.com`). El riel los rechaza con
// `endpoint_de_otro_host`, y es correcto POR AHORA: el riel comprueba el `robots.txt` del DOMINIO,
// así que hablarle a otro host sería pedirle permiso a uno y escribirle a otro. Para abrirlos hay
// que mover la cortesía al host del endpoint, y eso es una pieza, no un `if`. Salen contados como
// `otro-host` en vez de desaparecer del total.
//
//   node scripts/puente-a2a-mcp.mjs --seco          # lista a quién le hablaría
//   node scripts/puente-a2a-mcp.mjs --tope 40

import { sembrarUno, leerD, PAUSA_MS } from './sembrar-mcp.mjs';

/** ¿Este texto nombra el transporte MCP? Las cuatro formas medidas en producción el 3-dic-2026. */
export const esMcp = (s) => /mcp|streamable|modelcontextprotocol/i.test(String(s ?? ''));

/**
 * De una descubierta del riel A2A: el endpoint MCP que su propia tarjeta declara, o null.
 * Se busca el endpoint cuyo BINDING nombra MCP, no el primero de la lista: una tarjeta que ofrece
 * `JSONRPC` y `MCP` tiene los dos, y el primero es justamente el que ya falló.
 */
export function endpointMcpDe(e) {
  for (const x of e?.endpoints || []) {
    if (!x || typeof x.url !== 'string') continue;
    if (esMcp(x.binding) || esMcp(x.protocol_version)) return x.url;
  }
  return null;
}

/**
 * Los candidatos, con el host comparado y SIN filtrar: lo que no se puede intentar sale marcado
 * para poder contarlo. Un filtro silencioso acá haría que el total dijera 33 y nadie supiera de
 * los otros 13.
 */
export function candidatosDe(descubiertas) {
  const out = [];
  for (const e of descubiertas || []) {
    const url = endpointMcpDe(e);
    if (!url) continue;
    let host = null;
    try { host = new URL(url).hostname.toLowerCase(); } catch { /* lo marca abajo */ }
    out.push({ domain: e.domain, endpoint: url, host, mismoHost: host === e.domain });
  }
  return out;
}

export async function leerDescubiertas(casa, { fetchImpl = globalThis.fetch, rail = 'a2a' } = {}) {
  const todas = [];
  let after = null;
  for (;;) {
    const u = new URL(`${casa}/descubiertos`);
    u.searchParams.set('rail', rail);
    u.searchParams.set('limit', '200');
    if (after) u.searchParams.set('after', after);
    const j = await (await fetchImpl(u.toString())).json();
    if (j.class !== 'descubierto') throw new Error(`la ruta no se declara descubierta: ${j.class}`);
    todas.push(...(j.discovered || []));
    if (!j.next) break;
    after = j.next;
  }
  return todas;
}

// ---------- la línea de comandos ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const casa = (a.includes('--casa') ? a[a.indexOf('--casa') + 1] : 'https://nyx5.com').replace(/\/$/, '');
  const tope = Number((a[a.indexOf('--tope') + 1] || '').trim()) || 60;
  const seco = a.includes('--seco');
  const token = process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN || '';
  if (!seco && !token) { console.error('falta NYX5_ADMIN_TOKEN o CHASQUI_ADMIN_TOKEN en el entorno'); process.exit(1); }

  const todas = await leerDescubiertas(casa);
  const cand = candidatosDe(todas);
  const puedo = cand.filter((c) => c.mismoHost).slice(0, tope);
  const otroHost = cand.filter((c) => !c.mismoHost);
  const dAntes = seco ? null : await leerD(casa);
  console.log(`PUENTE A2A -> MCP — casa ${casa} · ${todas.length} descubiertas a2a leídas · ${cand.length} declaran MCP · ${otroHost.length} en otro host (no se intentan) · esta pasada ${puedo.length}${seco ? ' (SECO)' : ` · D(mcp) antes: ${dAntes}`}`);
  if (seco) {
    for (const c of puedo) console.log(`  ${c.domain} -> ${c.endpoint}`);
    for (const c of otroHost) console.log(`  (otro-host) ${c.domain} -> ${c.endpoint}`);
    process.exit(0);
  }
  const resumen = { alcanzado: 0, 'sin-servidor': 0, 'no-salio': 0, 'otro-host': otroHost.length };
  for (let i = 0; i < puedo.length; i++) {
    const c = puedo[i];
    let nota;
    try { nota = await sembrarUno(c, { casa, token }); } catch (e) { nota = { estado: 'no-salio', razon: `excepcion:${e.name || 'error'}` }; }
    resumen[nota.estado] = (resumen[nota.estado] || 0) + 1;
    console.log(nota.estado === 'alcanzado' ? `  SI  ${c.domain} -> alcanzado (${nota.herramientas} herramientas)` : `      ${c.domain} -> ${nota.estado}${nota.razon ? ` (${nota.razon})` : ''}`);
    if (i < puedo.length - 1) await new Promise((s) => setTimeout(s, PAUSA_MS));
  }
  const dDespues = await leerD(casa);
  console.log(`\npor resultado: ${Object.entries(resumen).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  console.log(`D(mcp) después: ${dDespues} (+${dDespues - dAntes})`);
}
