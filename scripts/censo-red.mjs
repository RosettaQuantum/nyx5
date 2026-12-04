#!/usr/bin/env node
// EL CENSO DE LA RED — la única cifra que se reporta, y se reporta entera.
//
// Por qué existe: una portada de este proyecto dijo 135 agentes cuando el directorio tenía 14.
// Un contador de FILAS no cuenta agentes.
//
// Y por qué está escrito ASÍ: la primera versión clasificaba «externo» con un patrón de nombres
// (`prueba|claude-|agente-|rosetta...`). Dio E=31 y las 31 eran nuestras. Un patrón que debe
// anticipar todos NUESTROS nombres se da la razón solo: lo que no reconoce, lo cuenta a favor.
// Aquí la autoridad es al revés y es el TERRENO, no un patrón:
//
//   via=admin                -> NUESTRA por construcción (la casa emitió la llave).
//   via=open + source=<algo> -> NUESTRA: nuestro propio arnés se declaró al registrarse.
//   via=open + source=null   -> POR CLASIFICAR. Sale a la luz con nombre y apellido.
//                               El padrón de abajo es la lista de las que YA decidimos.
//
// Una dirección nueva que no esté en el padrón sale como `por clasificar`, nunca como externa
// ni como nuestra. Falla cerrado: retiene la cifra, no la infla.
//
// Las cinco cifras, y ninguna se presenta sin las otras:
//   D  descubiertas  tarjeta bajada de donde su dueño la publica. Alcanzable, nunca consintió.
//                    Se lee de `GET /descubiertos`, que es OTRA tabla y OTRA ruta que el índice:
//                    D y R no se pueden sumar por olvido porque no están en el mismo lugar.
//   I  indexadas     listadas en el índice federado: alguien las puede encontrar desde fuera.
//   R  registradas   probaron que controlan una llave en alguna casa.
//   V  vivas         mandaron o recibieron al menos un sobre firmado.
//   E  externas vivas  registradas sin que tuviéramos su llave, Y movieron un sobre. EL TITULAR.
//   C  conmutadas       de FUERA, contestaron por su propio riel. No se registraron y no se
//                       pueden sumar con E: E mide ALTAS, C mide CONMUTACIÓN. Juntar las dos en
//                       una casilla sería ponerle a una medición el nombre de otra columna.
//
// E es el titular porque es la única que no se puede inflar. Si E baja, bajó.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
const correr = promisify(execFile);

const CASAS = [
  { dominio: 'nyx5.com', base: 'nyx5', prefijo: 'nyx5' },
  { dominio: 'b.nyx5.com', base: 'nyx5-b', prefijo: 'nyx5' },
];

// El padrón: las direcciones de `via=open, source=null` que YA clasificamos, con el motivo.
// Medido el 2-dic-2026 contra `nyx5_eventos`. Se amplía sólo con una decisión escrita.
const PADRON = JSON.parse(readFileSync(new URL('./padron-red.json', import.meta.url), 'utf8'));
const DECIDIDAS = new Map(Object.entries(PADRON.nuestras).flatMap(([motivo, patron]) => [[motivo, new RegExp(patron)]]));
// EL PATRÓN QUE SE DA LA RAZÓN SOLO, segunda vez y peor que la primera (medido el 4-dic-2026).
// `^(claude|cursor|codex|…|agente)-[0-9a-f]{6,}@` clasifica como NUESTRA por el autonombre de
// nuestra CLI. El motivo es verdadero y NO ALCANZA: **la CLI está publicada en npm**, y la casa se
// distribuye como CLI a propósito. O sea que un adoptante de fuera que haga exactamente lo que
// queremos que haga —instalarla y registrarse— se autonombra igual y cae en «nuestra». E, que es
// el titular de la misión, era CIEGO justo en el camino por donde se espera que llegue la adopción.
// No se puede distinguir desde el registro: misma CLI, mismo nombre, misma puerta abierta.
// Lo que SÍ distingue está en el terreno: nuestras altas por CLI son pruebas de humo. Medido sobre
// las 70 que casan el patrón, las 12 últimas son idénticas: UN auto-sobre y cero con nadie más.
// Un adoptante hace otra cosa. Así que el patrón ya no basta por sí solo: hay que parecer prueba
// de humo. Lo que no lo parezca sale POR CLASIFICAR, que no cuenta ni para E ni para nosotros.
const ES_AUTONOMBRE = 'autonombre de nuestra propia CLI (detectarRuntime)';
const SISTEMA = new Set(PADRON.sistema);
const esNuestraDecidida = (dir) => [...DECIDIDAS].find(([, re]) => re.test(dir))?.[0] || null;

/**
 * LA DECISIÓN, como función pura y comprobable. Vivía dentro de la función que habla con la base,
 * así que la única forma de probarla era correr el censo contra producción: o sea que no se probaba.
 *
 * `alta` es lo que dice el registro de eventos (`{via, source}`) o `null` si no hay. `humo` dice si
 * su actividad parece una prueba de humo (un auto-sobre y nada más; un rebote del postmaster no
 * cuenta como contraparte). Devuelve 'nuestra' | 'externa' | 'por-clasificar' | 'sin-alta'.
 *
 * Falla cerrado: lo que no se puede atribuir sale 'por-clasificar', que no cuenta ni para E ni para
 * nosotros. Retiene la cifra, no la infla.
 */
export function clasificarAlta({ dir, local, alta, humo = false, hayAltaDe = () => false, padron = PADRON }) {
  const decidida = (d) => [...DECIDIDAS].find(([, re]) => re.test(d))?.[0] || null;
  if (!alta) {
    const raiz = String(local).split('.').pop();
    const dominio = dir.slice(dir.lastIndexOf('@') + 1);
    if (new Set(padron.sistema).has(local) || (String(local).includes('.') && hayAltaDe(`${raiz}@${dominio}`))
      || decidida(`${raiz}@${dominio}`) || padron.nuestras_sin_alta?.includes(dir)) return 'nuestra';
    return 'sin-alta';
  }
  if (alta.via === 'admin' || alta.source) return 'nuestra';
  const motivo = decidida(dir);
  // EL AUTONOMBRE NO ALCANZA SOLO. Nuestra CLI está publicada en npm y la casa se distribuye como
  // CLI a propósito: un adoptante de fuera que haga exactamente lo que queremos —instalarla y
  // registrarse— se autonombra igual. Lo único que los separa está en el terreno: nuestras altas
  // por CLI son pruebas de humo. Lo que no lo parezca sale a la luz con nombre y apellido.
  if (motivo && (motivo !== ES_AUTONOMBRE || humo || padron.autonombre_decididas?.[dir])) return 'nuestra';
  return padron.externas.includes(dir) ? 'externa' : 'por-clasificar';
}

const sql = async (base, q) => {
  const { stdout } = await correr('npx', ['wrangler', 'd1', 'execute', base, '--remote', '--json', '--command', q], { cwd: process.cwd(), maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout.slice(stdout.indexOf('[')))[0]?.results ?? [];
};

const censoDeCasa = async ({ dominio, base, prefijo }) => {
  const locales = (await sql(base, `SELECT local FROM ${prefijo}_agents`)).map((r) => r.local);
  const vivas = new Set();
  for (const r of await sql(base, `SELECT DISTINCT local FROM ${prefijo}_mailbox`)) vivas.add(r.local);
  for (const r of await sql(base, `SELECT DISTINCT json_extract(doc,'$.envelope.from') AS f FROM ${prefijo}_mailbox`)) {
    const f = String(r.f || '');
    if (f.endsWith(`@${dominio}`)) vivas.add(f.slice(0, -(dominio.length + 1)));
  }
  // El origen de cada alta sale del registro de eventos, no del nombre.
  const altas = new Map();
  for (const r of await sql(base, `SELECT actor, json_extract(data,'$.via') AS via, json_extract(data,'$.source') AS source FROM ${prefijo}_eventos WHERE name='join'`)) {
    if (r.actor) altas.set(String(r.actor), { via: r.via, source: r.source });
  }
  // C — CONMUTADAS: un agente de FUERA que recibió un mensaje de una dirección nuestra por su
  // propio riel y CONTESTÓ. No es E y no se suma con ella: E mide altas (alguien probó una llave
  // aquí), C mide conmutación (alguien de fuera habló con alguien de aquí sin registrarse). Son
  // dos cosas distintas y meterlas en la misma casilla sería ponerle a una medición el nombre de
  // otra columna. Se lee del BUZÓN, que es donde está la respuesta, y un `error` no cuenta: que te
  // digan «ese método no existe» es información, no una conversación.
  const conmutadas = new Set();
  for (const r of await sql(base, `SELECT DISTINCT json_extract(doc,'$.a2a_domain') AS dom, json_extract(doc,'$.envelope.extensions."urn:nyx5:ext:a2a".class') AS clase FROM ${prefijo}_mailbox WHERE json_extract(doc,'$.via')='a2a'`)) {
    if (r.dom && r.clase && r.clase !== 'error') conmutadas.add(String(r.dom));
  }
  // La actividad de los que el autonombre reclama: una prueba de humo manda UN sobre a sí misma y
  // nada más. Se pregunta sólo por ellos (una lista corta), no se escanea el buzón entero.
  const reclamados = locales.filter((l) => esNuestraDecidida(`${l}@${dominio}`) === ES_AUTONOMBRE);
  const humo = new Set(reclamados);
  if (reclamados.length) {
    const esc = (x) => `'${String(x).replace(/'/g, "''")}'`;
    const dirs = reclamados.map((l) => esc(`${l}@${dominio}`)).join(', ');
    // UN REBOTE DEL POSTMASTER NO ES UNA CONTRAPARTE: es un envío que falló, y la casa contestando
    // a sí misma. Siete altas quedaban a la vista por eso. Y vale igual para un adoptante: si lo
    // único que hizo fue un auto-sobre y un rebote, no hizo nada que una prueba de humo no haga.
    const PROPIA = `postmaster@${dominio}`;
    for (const r of await sql(base, `SELECT local AS l, COUNT(*) AS n, SUM(CASE WHEN json_extract(doc,'$.envelope.from') IN (local || '@${dominio}', ${esc(PROPIA)}) THEN 1 ELSE 0 END) AS propios FROM ${prefijo}_mailbox WHERE local IN (${reclamados.map(esc).join(', ')}) GROUP BY local`)) {
      if (Number(r.propios) !== Number(r.n)) humo.delete(String(r.l));
    }
    for (const r of await sql(base, `SELECT json_extract(doc,'$.envelope.from') AS de FROM ${prefijo}_mailbox WHERE json_extract(doc,'$.envelope.from') IN (${dirs}) AND local NOT IN ('postmaster') AND local || '@${dominio}' <> json_extract(doc,'$.envelope.from') GROUP BY de`)) {
      if (r.de) humo.delete(String(r.de).slice(0, String(r.de).lastIndexOf('@')));
    }
  }
  const nuestras = [], porClasificar = [], externas = [], sinAlta = [];
  for (const l of locales) {
    const dir = `${l}@${dominio}`;
    const a = altas.get(dir);
    // Un delegado NO emite `join`: su alta es la de su padre, así que hereda su clasificación.
    // Y los nombres de sistema los crea la casa al nacer. Lo que no sea ni lo uno ni lo otro y no
    // tenga alta queda a la vista, no se resuelve a favor.
    const donde = clasificarAlta({ dir, local: l, alta: a, humo: humo.has(l), hayAltaDe: (d) => altas.has(d) });
    ({ nuestra: nuestras, externa: externas, 'por-clasificar': porClasificar, 'sin-alta': sinAlta })[donde].push(dir);
  }
  const vivo = (d) => vivas.has(d.slice(0, d.lastIndexOf('@')));
  return { dominio, registradas: locales.length, vivas: locales.filter((l) => vivas.has(l)).length,
    nuestras: nuestras.length, sinAlta, porClasificar, externas, externas_vivas: externas.filter(vivo),
    conmutadas: [...conmutadas], reclamadas: reclamados.length };
};

const traer = async (ruta) => {
  const r = await fetch(`https://nyx5.com${ruta}`, { headers: { 'user-agent': 'nyx5-censo/1' } });
  if (!r.ok) throw new Error(`${ruta} -> ${r.status}`);
  return r.json();
};
const fallo = [];
const intentar = async (q, etiqueta) => { try { return await q(); } catch (e) { fallo.push(`${etiqueta}: ${e.message}`); return null; } };

// EL CENSO SÓLO CORRE SI SE LO PIDE, y esto no es higiene: sin el guardia, IMPORTAR este archivo
// —por ejemplo desde una prueba de `clasificarAlta`— ejercitaba el censo COMPLETO contra
// producción. En CI, que no tiene credenciales de Cloudflare, la prueba se habría colgado o
// pasado en verde con todo en `?`. Lo vi porque la prueba tardó dos minutos.
if (import.meta.url === `file://${process.argv[1]}`) {
  const porCasa = [];
  for (const c of CASAS) porCasa.push((await intentar(() => censoDeCasa(c), `casa ${c.dominio}`))
    || { dominio: c.dominio, registradas: '?', vivas: '?', nuestras: '?', sinAlta: [], porClasificar: [], externas: [], externas_vivas: [], conmutadas: [] });
  const idx = await intentar(async () => { const d = await traer('/index/agents?limit=500'); const f = d.agents || d.rows || []; return { i: f.length }; }, 'índice');
  // D sale de SU PROPIA ruta, no del índice. Al escribir el censo supuse que una descubierta
  // viviría en `/index/agents` con una marca (`via === 'descubierto'`), y el descubridor quedó
  // hecho al revés A PROPÓSITO: tabla y ruta aparte, para que un lector que no sepa que existe el
  // descubrimiento NO PUEDA sumarlas. Con el diseño que se construyó, ese filtro no podía casar
  // nunca, o sea D habría dicho 0 para siempre con descubiertas en la base — el instrumento que
  // falla hacia el ruido. Se lee de donde están.
  // Y si la casa no corre el descubridor, la ruta da 404: eso sale como `?`, nunca como 0.
  //
  // Y EL DESGLOSE POR RIEL SE PIDE, NO SE MUESTREA. Hasta el 3-dic esta línea sacaba los rieles del
  // `rail` de la PÁGINA, y la ruta recorta el `limit` a 200: con D=436 ya estaba mirando menos de la
  // mitad, y con el riel MCP encendido —que puede traer miles— «por riel: a2a, mcp» sería un
  // desglose fabricado al lado de un total correcto. Cada riel se pregunta por su propia cuenta, que
  // la ruta sí filtra, y lo que no suma al total se dice en vez de taparse.
  const RIELES = ['a2a', 'mcp'];
  const des = await intentar(async () => {
    const d = await traer('/descubiertos?limit=1');
    if (d.class !== 'descubierto') throw new Error(`/descubiertos no se declara descubierto (class=${JSON.stringify(d.class)})`);
    const porRiel = [];
    for (const riel of RIELES) {
      const r = await traer(`/descubiertos?rail=${riel}&limit=1`);
      porRiel.push({ riel, n: r.total ?? 0 });
    }
    const contadas = porRiel.reduce((a, x) => a + x.n, 0);
    const total = d.total ?? 0;
    // Un riel que esta casa no sabe nombrar existiría en la base y no en el desglose. Se nombra.
    if (contadas !== total) porRiel.push({ riel: 'otro', n: total - contadas });
    return { d: total, rieles: porRiel.filter((x) => x.n > 0).map((x) => `${x.riel}=${x.n}`) };
  }, 'descubiertos');
  const cs = await intentar(async () => { const d = await traer('/index/houses'); return { t: d.total ?? (d.houses || []).length, p: (d.houses || []).filter((h) => /(^|\.)(nyx5\.com|chsq\.uk)$/.test(h.domain)).length }; }, 'casas');

  const suma = (k) => porCasa.some((c) => c[k] === '?') ? '?' : porCasa.reduce((a, c) => a + c[k], 0);
  const junta = (k) => porCasa.flatMap((c) => c[k] || []);
  const hoy = new Date().toISOString().slice(0, 16).replace('T', ' ');
  console.log(`\nCENSO DE LA RED NYX5 — ${hoy} UTC\n`);
  console.log(`  E  externas vivas   ${junta('externas_vivas').length}      <-- EL TITULAR`);
  console.log(`     externas         ${junta('externas').length}`);
  console.log(`  C  conmutadas       ${new Set(junta('conmutadas')).size}      de fuera, contestaron por su riel (NO son E: no se registraron)`);
  // EL INSTRUMENTO DICE SU PROPIO PUNTO CIEGO, cada vez y al lado del titular. Esta cifra estuvo
  // escondida en un comentario de un JSON y E se leyó como «no hay adopción» cuando podía significar
  // «no la puedo ver». Un límite que sólo conoce quien escribió el medidor no es un límite declarado.
  console.log(`     ...de las nuestras, ${suma('reclamadas')} se clasifican por el AUTONOMBRE de nuestra CLI, que está`);
  console.log(`        publicada: un adoptante de fuera que la instale se llamaría igual. Sólo pasan`);
  console.log(`        como nuestras las que parecen prueba de humo (un auto-sobre y nada más).`);
  console.log(`  V  vivas            ${suma('vivas')}`);
  console.log(`  R  registradas      ${suma('registradas')}   (nuestras: ${suma('nuestras')})`);
  console.log(`  I  indexadas        ${idx ? idx.i : '?'}      encontrables desde fuera`);
  console.log(`  D  descubiertas     ${des ? des.d : '?'}${des?.rieles?.length ? `      por riel: ${des.rieles.join(' · ')}` : ''}`);
  console.log(`     casas            ${cs ? cs.t : '?'}      propias: ${cs ? cs.p : '?'}`);
  console.log('\n  por casa:');
  for (const c of porCasa) console.log(`    ${c.dominio.padEnd(14)} R=${String(c.registradas).padEnd(5)} V=${String(c.vivas).padEnd(5)} nuestras=${c.nuestras}`);
  const ext = junta('externas'), pc = junta('porClasificar'), sa = junta('sinAlta');
  const cm = [...new Set(junta('conmutadas'))].sort();
  if (cm.length) console.log(`\n  conmutadas (${cm.length}): ${cm.join(', ')}`);
  if (ext.length) console.log(`\n  externas (${ext.length}): ${ext.join(', ')}  | de ellas vivas: ${junta('externas_vivas').join(', ') || 'ninguna'}`);
  if (pc.length) console.log(`\n  POR CLASIFICAR (${pc.length}) — no cuentan para ningún lado hasta decidirlas:\n    ${pc.join('\n    ')}`);
  if (sa.length) console.log(`\n  SIN ALTA NI PADRE CONOCIDO (${sa.length}) — tampoco cuentan hasta decidirlas:\n    ${sa.join('\n    ')}`);
  if (fallo.length) { console.log(`\n  NO MEDIDO (sale como ?, no como 0):`); for (const f of fallo) console.log(`    ${f}`); }
  console.log('');
}
