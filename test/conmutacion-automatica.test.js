// node --test test/
// LA PASADA DE CONMUTACIÓN EN EL RELOJ (3-dic-2026). Hasta hoy la corría una persona a mano, y el
// log del script cerraba diciendo «mañana sigue solo» — era mentira: nada la programaba. Con 1.091
// descubiertos y 150 hablados, el número de la misión sólo crecía si alguien se acordaba de correr
// un script. Un número que depende de que alguien se acuerde no es una red creciendo.
//
// Lo que esta suite sostiene, y por qué:
//   - **apagada por defecto**, y sin la dirección que firma tampoco corre: una dirección que le
//     escribe a terceros no se adivina;
//   - **UN dominio por llamada**: el reloj corre cada minuto y el cupo del riel es el que manda;
//   - **nunca dos veces al mismo**, y la reserva es atómica (`kvPutIfAbsent`), no un
//     lee-modifica-escribe;
//   - **la reserva se suelta SÓLO cuando sabemos que no salió nada.** Si llegamos a hablarle al
//     tercero y falló, la reserva queda: un timeout no distingue «no llegó» de «llegó y el agente
//     ya hizo el trabajo», y en la duda no se le vuelve a escribir;
//   - **el cursor avanza igual** sobre los ya hablados, porque si no la pasada releería los
//     primeros para siempre;
//   - **la carta es la aprobada** y sale textual.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { CARTAS } from '../src/correo/cartas.js';

const DESDE = 'nicholas';
const CONTESTA = { jsonrpc: '2.0', id: 1, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'ok' }] } };
const okJson = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
const fetchProhibido = () => { throw new Error('por este camino NO se le habla a un tercero'); };

const descubierto = (dom, i) => ({
  class: 'descubierto', rail: 'a2a', consent: 'none', id: `a2a:${dom}`, domain: dom,
  name: dom, description: null, endpoint: `https://${dom}/a2a`,
  endpoints: [{ url: `https://${dom}/a2a`, binding: 'JSONRPC', protocol_version: '0.3.0' }],
  protocol_version: '0.3.0', agent_version: '1', skills: [], accepts: [], produces: [], provider: null,
  source_url: `https://${dom}/.well-known/agent-card.json`, fetched_at: '2026-12-02T22:00:00.000Z',
  sha256: String(i).padStart(64, '0'), bytes: 100,
});

let n = 0;
async function casa({ a2a = {}, doms = ['uno.ai', 'dos.ai', 'tres.ai'], log } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-conmutar-'));
  const dom = `c${++n}.test`;
  const e = new Estafeta({
    domain: dom, dataDir: path.join(tmp, dom), adminToken: 't',
    libro: { feePct: 0, welcome: 0 }, eventos: true,
    a2a: { enabled: true, senders: ['*'], conmutar: true, conmutar_desde: `${DESDE}@${dom}`, ...a2a },
    log: log || (() => {}),
  });
  await e.init();
  for (const [i, d] of doms.entries()) await e.store.descubiertoPut(descubierto(d, i));
  return { e, dom };
}
function espia(respuesta = CONTESTA) {
  const llamadas = [];
  return { llamadas, fetchImpl: async (url, opts) => { llamadas.push({ url, body: JSON.parse(opts?.body || '{}') }); return okJson(respuesta); } };
}
const notaDe = (e, dom, carta = 'alcance') => e.store.kvGet('conmutacion', `${carta}:${dom}`);
// EL ORDEN NO ES EL DE INSERCIÓN: `descubiertosList` pagina por `id` ascendente, y el id es
// `a2a:<dominio>`, así que el padrón se recorre alfabéticamente por dominio. Lo escribo acá porque
// escribí la primera versión de estas pruebas suponiendo el orden de inserción y fallaron tres:
// una pasada que dependiera del orden de llegada se habría llevado la misma sorpresa en producción.
const ORDEN = ['dos.ai', 'tres.ai', 'uno.ai'];

test('APAGADA por defecto: encender el riel no enciende la pasada', async () => {
  const { e } = await casa({ a2a: { conmutar: false } });
  const r = await e.pasadaDeConmutacion({ fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.match(r.reason, /automatic switching pass is off/);
});

test('sin la dirección que firma, la pasada NO corre: no se adivina un remitente', async () => {
  const { e } = await casa({ a2a: { conmutar_desde: '' } });
  const r = await e.pasadaDeConmutacion({ fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no sending address/);
});

test('con el riel de SALIDA apagado la pasada tampoco habla', async () => {
  const { e } = await casa({ a2a: { enabled: false } });
  const r = await e.pasadaDeConmutacion({ fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.match(r.reason, /outbound rail is off/);
});

test('UN dominio por llamada, y la carta sale TEXTUAL', async () => {
  const { e } = await casa();
  const { llamadas, fetchImpl } = espia();
  const r = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.estado, 'conmutado');
  assert.equal(llamadas.length, 1, 'uno por llamada, no la página entera');
  const partes = llamadas[0].body?.params?.message?.parts || [];
  assert.equal(partes.map((x) => x.text).join(''), CARTAS.alcance.texto, 'la carta aprobada, letra por letra');
});

test('tres llamadas hablan con TRES dominios distintos, en orden y sin repetir', async () => {
  const { e } = await casa();
  const { llamadas, fetchImpl } = espia();
  const vistos = [];
  for (let i = 0; i < 3; i++) vistos.push((await e.pasadaDeConmutacion({ fetchImpl })).domain);
  assert.deepEqual(vistos, ORDEN, 'el padrón se recorre por id (= dominio), no por orden de llegada');
  assert.equal(new Set(llamadas.map((l) => l.url)).size, 3);
});

test('NUNCA dos veces al mismo: lo ya hablado se salta y el cursor avanza igual', async () => {
  // Si el cursor no avanzara sobre un dominio ya hablado, la pasada se quedaría releyendo los
  // primeros para siempre y el número no se movería nunca más.
  const { e } = await casa();
  const { fetchImpl } = espia();
  const primero = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(primero.domain, ORDEN[0]);
  await e.store.kvPut('conmutacion', 'cursor:recorrido', { after: null });   // se pierde el cursor
  const r = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(r.domain, ORDEN[1], `${ORDEN[0]} ya tiene reserva: se salta aunque el cursor vuelva atrás`);
});

test('la reserva es ATÓMICA: dos pasadas en paralelo no le hablan dos veces al mismo', async () => {
  const { e } = await casa({ doms: ['solo.ai'] });
  const { llamadas, fetchImpl } = espia();
  const [a, b] = await Promise.all([e.pasadaDeConmutacion({ fetchImpl }), e.pasadaDeConmutacion({ fetchImpl })]);
  const hablaron = [a, b].filter((x) => x.domain === 'solo.ai');
  assert.equal(llamadas.length, 1, 'un solo envío a solo.ai, pase lo que pase con el orden');
  assert.equal(hablaron.length, 1);
});

test('EL FRENO suelta la reserva: el dominio vuelve a la cola y el cursor NO avanza', async () => {
  // Si la reserva no se soltara, ese dominio quedaría sin hablar para siempre por un tope de hoy.
  // EL FRENO QUE LLEGA ACÁ ES EL DE POR MINUTO, no el del día: desde que la pasada LEE el cupo
  // diario antes de intentar, el del día ya no puede alcanzar este camino —ataja antes de reservar,
  // que es mejor— y usarlo acá dejaría la prueba en verde sin probar nada. El de por minuto y el de
  // cortesía por destino siguen entrando con la reserva ya puesta, así que soltarla sigue
  // importando y esto es lo que lo sostiene.
  const { e } = await casa();
  const { llamadas, fetchImpl } = espia();
  const primero = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(primero.domain, ORDEN[0]);
  e.a2aRate = { allow: async () => false, retryAfter: () => 30 };   // se agotó el tope por minuto
  const frenado = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(frenado.ok, false);
  assert.equal(frenado.frenado, true);
  assert.equal(frenado.code, 429);
  assert.equal(frenado.domain, ORDEN[1]);
  assert.equal(llamadas.length, 1, 'el frenado NO salió');
  assert.equal(await notaDe(e, ORDEN[1]), null, `la reserva se soltó: ${ORDEN[1]} vuelve a la cola`);
  assert.equal((await e.store.kvGet('conmutacion', 'cursor:recorrido'))?.after, `a2a:${ORDEN[0]}`,
    `el cursor quedó en ${ORDEN[0]}: mañana le toca ${ORDEN[1]} y no ${ORDEN[2]}`);
});

test('si LLEGAMOS a hablarle y falló, la reserva QUEDA: en la duda no se escribe dos veces', async () => {
  // Un timeout no distingue «no llegó» de «llegó y el agente ya hizo el trabajo».
  const { e } = await casa();
  const r = await e.pasadaDeConmutacion({ fetchImpl: async () => { throw new Error('se cayó la red'); } });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.estado, 'no-salio');
  const nota = await notaDe(e, ORDEN[0]);
  assert.equal(nota?.estado, 'no-salio', 'queda anotado, no soltado');
  const siguiente = await e.pasadaDeConmutacion({ fetchImpl: async () => { throw new Error('otra vez'); } });
  assert.equal(siguiente.domain, ORDEN[1], `y no se reintenta ${ORDEN[0]}`);
});

test('un `error` del otro lado se anota como error, NO como conmutado', async () => {
  const { e } = await casa();
  const { fetchImpl } = espia({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no such method' } });
  const r = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(r.estado, 'error-del-otro');
  assert.equal((await notaDe(e, ORDEN[0])).estado, 'error-del-otro');
});

test('agotado el padrón, el cursor se BORRA para recoger a los descubiertos después', async () => {
  const { e } = await casa({ doms: ['uno.ai'] });
  const { fetchImpl } = espia();
  assert.equal((await e.pasadaDeConmutacion({ fetchImpl })).domain, 'uno.ai');
  const vacio = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(vacio.agotado, true);
  assert.equal(await e.store.kvGet('conmutacion', 'cursor:recorrido'), null, 'el cursor se borró');
  // Y volver al principio NO le habla dos veces: lo que filtra es la reserva, no el cursor.
  await e.store.descubiertoPut(descubierto('nuevo.ai', 9));
  const r = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(r.domain, 'nuevo.ai');
});

test('la casa no se habla a sí misma ni a un descubierto sin dominio', async () => {
  const { e, dom } = await casa({ doms: [] });
  await e.store.descubiertoPut(descubierto(dom, 1));
  await e.store.descubiertoPut({ ...descubierto('x.ai', 2), domain: '' });
  const { llamadas, fetchImpl } = espia();
  const r = await e.pasadaDeConmutacion({ fetchImpl });
  assert.equal(llamadas.length, 0, 'ninguno de los dos es un destino');
  assert.equal(r.domain, undefined);
});

test('una carta SIN aprobar no sale por el reloj tampoco', async () => {
  // La compuerta de §5 vale en los dos caminos. Si sólo estuviera en la línea de comandos, el
  // reloj sería la forma de saltearla sin querer.
  const { e } = await casa({ a2a: { conmutar_carta: 'no-existe' } });
  const r = await e.pasadaDeConmutacion({ fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no existe la carta/);
});

test('el reloj la llama, y una petición cualquiera NO', async () => {
  // Le habla a un tercero: no la paga el tick de la petición de alguien. Y va envuelta, para que
  // un fallo hablándole a un descubierto no pueda tumbar la entrega del correo de todos.
  const src = fs.readFileSync(new URL('../src/correo/estafeta.js', import.meta.url), 'utf8');
  assert.match(src, /if \(programado && this\.conmutador\.enabled\) \{\s*\n\s*try \{/);
  const worker = fs.readFileSync(new URL('../src/plataformas/worker.js', import.meta.url), 'utf8');
  assert.match(worker, /conmutar: cfg\('A2A_CONMUTAR'\) === 'on'/, 'la perilla tiene que estar cableada');
  assert.match(worker, /conmutar_desde: cfg\('A2A_CONMUTAR_DESDE'\)/);
});

// ─── LA INVITACIÓN GANA EL CUPO: el embudo al derecho ─────────────────────────────────────────
// Defecto real, y lo creé yo al encender el reloj: el reloj se come los 150 del día con la carta
// FRÍA, y los que YA CONTESTARON —los únicos que pueden dar un alta, o sea lo único que mueve E
// de 0— siguen esperando su invitación. Con `invita`, al caminar el padrón un dominio que contestó
// recibe la invitación antes de que el cupo se gaste en saludos a desconocidos.

test('un dominio que YA CONTESTÓ recibe la INVITACIÓN, no otro saludo frío', async () => {
  const { e } = await casa({ a2a: { conmutar_invita: true } });
  const s = espia();
  // `dos.ai` va primero en el padrón (pagina por id, o sea alfabético) y ya contestó la fría.
  await e.store.kvPut('conmutacion', 'alcance:dos.ai', { estado: 'conmutado', clase: 'message' });
  const r = await e.pasadaDeConmutacion({ fetchImpl: s.fetchImpl });
  assert.equal(r.domain, 'dos.ai');
  assert.equal(r.carta, 'invitacion');
  assert.equal(s.llamadas.length, 1);
  assert.match(s.llamadas[0].body.params.message.parts[0].text, /Registration is open/);
  assert.equal(s.llamadas[0].body.params.message.parts[0].text, CARTAS.invitacion.texto);
  assert.equal((await notaDe(e, 'dos.ai', 'invitacion'))?.estado, 'conmutado');
});

test('con la invitación ya puesta, el mismo dominio NO recibe una tercera carta', async () => {
  const { e } = await casa({ a2a: { conmutar_invita: true } });
  const s = espia();
  await e.store.kvPut('conmutacion', 'alcance:dos.ai', { estado: 'conmutado', clase: 'message' });
  await e.store.kvPut('conmutacion', 'invitacion:dos.ai', { estado: 'conmutado', clase: 'message' });
  const r = await e.pasadaDeConmutacion({ fetchImpl: s.fetchImpl });
  assert.notEqual(r.domain, 'dos.ai');       // pasó de largo y le habló al siguiente
  assert.equal(s.llamadas.length, 1);
  assert.equal(s.llamadas[0].body.params.message.parts[0].text, CARTAS.alcance.texto);
});

test('un `error-del-otro` NO contestó: le toca el saludo frío, no la invitación', async () => {
  const { e } = await casa({ a2a: { conmutar_invita: true } });
  const s = espia();
  // Su riel devolvió un error. La reserva de `alcance` existe, así que el cursor pasa de largo:
  // lo que NO puede pasar es que un error se lea como «contestó» y se le mande la invitación.
  await e.store.kvPut('conmutacion', 'alcance:dos.ai', { estado: 'error-del-otro', clase: 'error' });
  const r = await e.pasadaDeConmutacion({ fetchImpl: s.fetchImpl });
  assert.notEqual(r.domain, 'dos.ai');
  assert.equal(await notaDe(e, 'dos.ai', 'invitacion'), null);
});

test('con `invita` apagado el comportamiento es el de antes: sólo la carta fría', async () => {
  const { e } = await casa();                                  // invita: false por defecto
  const s = espia();
  await e.store.kvPut('conmutacion', 'alcance:dos.ai', { estado: 'conmutado', clase: 'message' });
  const r = await e.pasadaDeConmutacion({ fetchImpl: s.fetchImpl });
  assert.notEqual(r.domain, 'dos.ai');
  assert.equal(s.llamadas[0].body.params.message.parts[0].text, CARTAS.alcance.texto);
  assert.equal(await notaDe(e, 'dos.ai', 'invitacion'), null);
});

test('una carta sin aprobar NO empieza el recorrido: se para antes de mirar un dominio', async () => {
  const { e } = await casa({ a2a: { conmutar_invita: true } });
  const sinAprobar = { ...CARTAS, invitacion: { ...CARTAS.invitacion, aprobado: false } };
  const original = CARTAS.invitacion.aprobado;
  CARTAS.invitacion.aprobado = false;
  try {
    const r = await e.pasadaDeConmutacion({ fetchImpl: fetchProhibido });
    assert.equal(r.ok, false);
    assert.match(r.reason, /NO está aprobada/);
    assert.equal(await e.store.kvGet('conmutacion', 'cursor:recorrido'), null);
  } finally { CARTAS.invitacion.aprobado = original; void sinAprobar; }
});

test('el cursor del RECORRIDO reemplaza al de la carta, y el viejo se borra', async () => {
  const { e } = await casa();
  await e.store.kvPut('conmutacion', 'cursor:alcance', { after: 'a2a:viejo' });
  await e.pasadaDeConmutacion({ fetchImpl: espia().fetchImpl });
  assert.equal(await e.store.kvGet('conmutacion', 'cursor:alcance'), null, 'el viejo no queda sumando');
  assert.ok((await e.store.kvGet('conmutacion', 'cursor:recorrido'))?.after);
});

// ─── EL CUPO GASTADO NO SE REINTENTA CADA MINUTO ──────────────────────────────────────────────
// Defecto medido en producción el 3-dic: `_frenosDeRiel` SUMA y después compara —un contador
// atómico no permite comparar antes de sumar sin una carrera—, así que cada pasada frenada quemaba
// un punto del contador del día. Con el reloj cada minuto son ~240 intentos inútiles por noche: el
// contador pasó de 151 a 152 sin que saliera nada, y camino a decir ~390 cuando salieron 151. Un
// contador que cuenta los rechazos deja de ser la medición que su nombre promete.

test('con el cupo del día gastado la pasada NO intenta: ni habla ni toca el contador', async () => {
  const { e, dom } = await casa({ a2a: { day_max: 3 } });
  await e.store.kvIncrement('a2a-fianza', `${DESDE}@${dom}:${new Date().toISOString().slice(0, 10)}`, null, Date.now());
  await e.store.kvIncrement('a2a-fianza', `${DESDE}@${dom}:${new Date().toISOString().slice(0, 10)}`, null, Date.now());
  await e.store.kvIncrement('a2a-fianza', `${DESDE}@${dom}:${new Date().toISOString().slice(0, 10)}`, null, Date.now());
  const r = await e.pasadaDeConmutacion({ fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.cupoGastado, true);
  assert.equal(r.usado, 3);
  assert.match(r.reason, /waits for the next UTC day/);
  // Lo que de verdad se prueba: el contador NO subió, y no quedó ni cursor ni reserva.
  const usado = await e.store.kvGet('a2a-fianza', `${DESDE}@${dom}:${new Date().toISOString().slice(0, 10)}`);
  assert.equal(Number(usado), 3, 'una pasada que no intenta no quema cupo');
  assert.equal(await e.store.kvGet('conmutacion', 'cursor:recorrido'), null);
});

test('con cupo disponible la pasada corre igual: la lectura no es un freno nuevo', async () => {
  const { e, dom } = await casa({ a2a: { day_max: 3 } });
  await e.store.kvIncrement('a2a-fianza', `${DESDE}@${dom}:${new Date().toISOString().slice(0, 10)}`, null, Date.now());
  const s = espia();
  const r = await e.pasadaDeConmutacion({ fetchImpl: s.fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(s.llamadas.length, 1);
});

// ─── UNA PASADA QUE NO HACE NADA LO DICE ──────────────────────────────────────────────────────
// Al atajar el cupo gastado, el retorno temprano no trae `domain`, y el reloj sólo registraba si
// lo había: la pasada quedó MUDA. Una pasada muda no se distingue de una que no corrió, y «algo
// que dice estar bien y no lo está» es el modo de fallo dominante de esta casa. Se falla hacia el
// ruido: son ~240 líneas la noche que el cupo está gastado y se pagan con gusto.

test('con el cupo gastado el reloj REGISTRA que no habló: una pasada muda no se distingue de una que no corrió', async () => {
  const lineas = [];
  const hoy = new Date().toISOString().slice(0, 10);
  const { e, dom } = await casa({ a2a: { day_max: 1 }, log: (m) => lineas.push(m) });
  await e.store.kvIncrement('a2a-fianza', `${DESDE}@${dom}:${hoy}`, null, Date.now());
  await e.tick({ programado: true });
  const dicho = lineas.filter((l) => l.startsWith('conmutación:'));
  assert.equal(dicho.length, 1, `el reloj no dijo nada: ${JSON.stringify(lineas)}`);
  assert.match(dicho[0], /sin hablar/);
  assert.match(dicho[0], /waits for the next UTC day/);
});

test('cuando SÍ habla, el reloj registra a quién y con qué resultado', async () => {
  const lineas = [];
  const { e } = await casa({ log: (m) => lineas.push(m) });
  e.a2aOut = async () => ({ ok: true, class: 'message', sent: true });
  await e.tick({ programado: true });
  const dicho = lineas.filter((l) => l.startsWith('conmutación:'));
  assert.equal(dicho.length, 1);
  assert.match(dicho[0], new RegExp(`${ORDEN[0]} -> conmutado`));
});
