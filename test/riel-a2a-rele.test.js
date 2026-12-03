// node --test test/
// NX-RED-9 · EL RELÉ: un agente de FUERA le pide a esta casa que le hable a OTRO agente de fuera.
// Es la función de conmutar —Visa conmuta en los dos sentidos— y es la superficie con la peor forma
// de riesgo del sistema: «cualquiera le escribe a cualquiera» es un relé de spam con nuestro
// dominio en el sobre. Es la misma razón por la que la SALIDA de correo está cerrada desde el
// 11-sep-2026, así que esta puerta se construye con la misma desconfianza.
//
// Lo que esta suite sostiene, y por qué cada cosa:
//   - **apagada por defecto**, con perilla PROPIA: encender la entrada es aceptar correo para los
//     nuestros, no prestar el dominio para hablarle a un tercero. Son dos decisiones.
//   - **la puerta abierta NUNCA releva.** Del otro lado de la puerta abierta no hay identidad, y
//     relevar para un anónimo es exactamente el relé abierto que nadie quiere alojar.
//   - **sólo a un DESCUBIERTO, por su dominio.** El endpoint sale siempre de una tarjeta que su
//     dueño publicó; una URL no se puede expresar y por eso no se puede pedir.
//   - **no es una puerta trasera al riel de salida**: con la salida apagada, el relé tampoco sale.
//   - **el rastro va ANTES de la petición.** Un timeout no distingue «no salió» de «salió y el otro
//     ya hizo el trabajo», y acá el que queda expuesto si eso se pierde es un tercero.
//   - **lo que sale va MARCADO** y dice que el origen es una declaración sin firma.
//   - **nada entra a ningún buzón**: el que pide el relé no tiene cuenta acá, y guardarle algo
//     sería inventarle una.
//
// Las casas se arman con `.init()` y sin puerto: el relé no pasa por HTTP, así que levantar un
// servidor sólo agregaría contención de puertos a una prueba que no la necesita.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
const worker = fs.readFileSync(new URL('../src/plataformas/worker.js', import.meta.url), 'utf8');
import { META_PARA, META_DE, FIANZA_A2A } from '../src/correo/riel-a2a.js';

const TOKEN = 'invitacion-de-prueba-rele';
const DESCUBIERTO = {
  class: 'descubierto', rail: 'a2a', consent: 'none', id: 'a2a:ztds.ai', domain: 'ztds.ai',
  name: 'ZTDS', description: null, endpoint: 'https://ztds.ai/a2a',
  endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC', protocol_version: '0.3.0' }],
  protocol_version: '0.3.0', agent_version: '1', skills: [], accepts: [], produces: [], provider: null,
  source_url: 'https://ztds.ai/.well-known/agent-card.json', fetched_at: '2026-12-02T22:00:00.000Z',
  sha256: 'a'.repeat(64), bytes: 500,
};
const CONTESTA = { jsonrpc: '2.0', id: 1, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'recibido, gracias' }] } };
const okJson = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
const fetchProhibido = () => { throw new Error('por este camino NO se le pide nada a un tercero'); };

let n = 0;
async function casa({ a2a = {}, descubierto = DESCUBIERTO } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-rele-'));
  const dom = `r${++n}.test`;
  const e = new Estafeta({
    domain: dom, dataDir: path.join(tmp, dom), adminToken: 't',
    libro: { feePct: 0, welcome: 0 }, eventos: true,
    a2a: { enabled: true, in: true, in_tokens: [TOKEN], rele: true, ...a2a }, log: () => {},
  });
  await e.init();
  if (descubierto) await e.store.descubiertoPut(descubierto);
  return { e, dom };
}
/** Un pedido A2A de verdad, dirigido a un tercero por el riel (`a2a:<dominio>`). */
const pedido = (para, { texto = 'hola tercero', de = 'alguien@ajeno.test' } = {}) => ({
  jsonrpc: '2.0', id: 7, method: 'message/send',
  params: { message: { kind: 'message', messageId: `m-${Math.random()}`, role: 'user', parts: [{ kind: 'text', text: texto }], metadata: { [META_PARA]: para, [META_DE]: de } } },
});
/** Un fetch que captura lo que se le mandó al tercero, para poder mirar el texto que salió. */
function espia(respuesta = CONTESTA) {
  const llamadas = [];
  return { llamadas, fetchImpl: async (url, opts) => { llamadas.push({ url, body: JSON.parse(opts?.body || '{}') }); return okJson(respuesta); } };
}
const textoQueSalio = (llamadas) => {
  const m = llamadas[0]?.body?.params?.message;
  return (m?.parts || []).map((p) => p.text).join('');
};

test('APAGADO por defecto: encender la entrada no enciende el relé', async () => {
  const { e } = await casa({ a2a: { rele: false } });
  const r = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.code, 503, '503 y no 403: no es que este pedido no pueda, es que la casa no ofrece el relé');
  assert.match(r.reason, /does not relay/);
});

test('LA PUERTA ABIERTA NO RELEVA: sin token no se le habla a un tercero', async () => {
  // Es la regla que separa «esta casa recibe correo de cualquiera» de «esta casa es el relé de
  // cualquiera». Con `in_open` encendido la primera vale; la segunda sigue cerrada.
  const { e } = await casa({ a2a: { in_open: true } });
  const r = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: null, fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.code, 403);
  assert.match(r.reason, /needs the token/);
});

test('con la SALIDA apagada el relé tampoco sale: no es una puerta trasera', async () => {
  const { e } = await casa({ a2a: { enabled: false } });
  const r = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.code, 503);
  assert.match(r.reason, /does not speak foreign rails/);
});

test('sólo a un DESCUBIERTO: a quien no está en el padrón no se le habla', async () => {
  const { e } = await casa({ descubierto: null });
  const r = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.code, 404);
  assert.match(r.reason, /discover it first/);
});

test('una URL no se puede pedir: el destino es un dominio o no es nada', async () => {
  const { e } = await casa();
  for (const malo of ['a2a:https://ztds.ai/a2a', 'a2a:ztds.ai/a2a', 'a2a:', 'a2a:  ']) {
    const r = await e.a2aIn({ cuerpo: pedido(malo), token: TOKEN, fetchImpl: fetchProhibido });
    assert.equal(r.ok, false, malo);
    assert.ok([400, 404].includes(r.code), `${malo} -> ${r.code}`);
  }
});

test('un dominio PELADO no se releva: sigue siendo un destinatario inválido', async () => {
  // El relé se pide con la forma explícita `a2a:<dominio>`. Si un dominio pelado también relevara,
  // un `urn:nyx5:to` mal escrito dirigido a esta casa saldría hacia afuera.
  const { e } = await casa();
  const r = await e.a2aIn({ cuerpo: pedido('ztds.ai'), token: TOKEN, fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.ok(!/relay/i.test(r.reason), `no debería hablar de relé: ${r.reason}`);
});

test('el destino no puede ser esta misma casa: eso es un destinatario local', async () => {
  const { e, dom } = await casa();
  const r = await e.a2aIn({ cuerpo: pedido(`a2a:${dom}`), token: TOKEN, fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.code, 400);
  assert.match(r.reason, /this house/);
});

test('RELEVA: el mensaje sale al tercero y su respuesta vuelve en la MISMA respuesta', async () => {
  const { e } = await casa();
  const { llamadas, fetchImpl } = espia();
  const r = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.relevado, true);
  assert.equal(r.to, 'a2a:ztds.ai');
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].url, 'https://ztds.ai/a2a');
  assert.match(r.mensaje, /Relayed to ztds\.ai/);
  assert.match(r.mensaje, /recibido, gracias/, 'lo que contestó el tercero vuelve al que pidió');
});

test('lo que SALE va marcado como relé y el origen como una DECLARACIÓN', async () => {
  // El tercero tiene que poder ver dos cosas: que esto pasó por un relé, y que el remitente no
  // está verificado. Presentarlo como si lo hubiéramos escrito nosotros sería mentir con firma.
  const { e, dom } = await casa();
  const { llamadas, fetchImpl } = espia();
  await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai', { texto: 'el cuerpo original', de: 'x@ajeno.test' }), token: TOKEN, fetchImpl });
  const salio = textoQueSalio(llamadas);
  assert.match(salio, new RegExp(`relayed by ${dom.replace('.', '\\.')}`));
  assert.match(salio, /x@ajeno\.test/);
  assert.match(salio, /unverified/);
  assert.match(salio, /el cuerpo original/, 'el texto original va completo');
});

test('sin `urn:nyx5:from` el relé igual sale, pero dice que no sabe quién pide', async () => {
  const { e } = await casa();
  const { llamadas, fetchImpl } = espia();
  const cuerpo = pedido('a2a:ztds.ai');
  delete cuerpo.params.message.metadata[META_DE];
  const r = await e.a2aIn({ cuerpo, token: TOKEN, fetchImpl });
  assert.equal(r.ok, true, r.reason);
  assert.match(textoQueSalio(llamadas), /unidentified sender/);
});

test('EL RASTRO VA ANTES: si la petición al tercero revienta, el evento ya está', async () => {
  // Un timeout no distingue «no salió» de «salió y el otro ya hizo el trabajo». El rastro tiene
  // que ser SUPERCONJUNTO de lo que salió, y acá el que queda expuesto si se pierde es un tercero.
  const { e } = await casa();
  const r = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl: async () => { throw new Error('se cayó la red'); } });
  assert.equal(r.ok, false);
  const rele = await e.store.listEvents({ name: 'a2a_rele' });
  assert.equal(rele.length, 1, 'el evento tiene que estar aunque la petición haya fallado');
  assert.equal(rele[0].data.domain, 'ztds.ai');
  assert.equal(rele[0].actor, `rele@${e.domain}`, 'la cubeta única queda nombrada en el rastro');
});

test('el rastro NUNCA lleva el texto: lo escribió un desconocido', async () => {
  const { e } = await casa();
  const { fetchImpl } = espia();
  await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai', { texto: 'SECRETO-DEL-TERCERO' }), token: TOKEN, fetchImpl });
  const eventos = await e.store.listEvents({});
  assert.ok(eventos.length > 0, 'si no hay eventos esta prueba no prueba nada');
  assert.ok(!JSON.stringify(eventos).includes('SECRETO-DEL-TERCERO'), 'el texto ajeno no se registra');
});

test('un relé NO entra a ningún buzón: el que lo pide no tiene cuenta acá', async () => {
  const { e } = await casa();
  const { fetchImpl } = espia();
  await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl });
  for (const local of ['rele', 'ztds', 'alguien']) {
    assert.deepEqual(await e.store.listMail(local), [], `${local} no debería tener nada`);
  }
});

test('con el relé encendido, la entrega LOCAL sigue funcionando igual', async () => {
  // La rama nueva se decide antes de parsear al destinatario local. Si se tragara los destinos
  // locales, encender el relé rompería la puerta de entrada en silencio.
  const { e, dom } = await casa();
  await e.registerAgent({ chasqui: '1', local: 'marta', sig: 'x'.repeat(43), enc: 'y'.repeat(43) }).catch(() => {});
  const existe = await e.store.getAgent('marta');
  assert.ok(existe, 'el alta de prueba tiene que haber quedado');
  const r = await e.a2aIn({ cuerpo: pedido(`marta@${dom}`), token: TOKEN, fetchImpl: fetchProhibido });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.relevado, undefined, 'una entrega local no es un relé');
  assert.equal(r.to, `marta@${dom}`);
});

test('LOS FRENOS VALEN IGUAL: el relé no es un camino sin cupo', async () => {
  // Esta prueba existe porque borrar los frenos del relé pasaba en SILENCIO. Era la única
  // mutación muda de las nueve, y justo la que convierte esto en un relé de volumen: el cupo del
  // día no nos protege a nosotros, protege al tercero, porque contestarnos le cuesta plata.
  const { e } = await casa({ a2a: { day_max: 2 } });
  const { fetchImpl, llamadas } = espia();
  const relevar = () => e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl });
  assert.equal((await relevar()).ok, true);
  assert.equal((await relevar()).ok, true);
  const tercero = await relevar();
  assert.equal(tercero.ok, false, 'el tercer relé tiene que chocar con el cupo del día');
  assert.equal(tercero.code, 403);
  assert.match(tercero.reason, /quota of 2 a2a messages per UTC day/);
  assert.equal(llamadas.length, 2, 'y el que choca con el cupo NO sale: el freno va antes de hablar');
});

test('el cupo del relé es UNA cubeta de toda la casa, no una por el que lo pide', async () => {
  // Si el cupo fuera por `urn:nyx5:from`, el que pide elegiría su propio cupo cambiando una cadena
  // que nadie firmó. La cubeta es `rele@<casa>` y es la misma para todos a propósito.
  const { e } = await casa({ a2a: { day_max: 1 } });
  const { fetchImpl, llamadas } = espia();
  assert.equal((await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai', { de: 'uno@ajeno.test' }), token: TOKEN, fetchImpl })).ok, true);
  const otro = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai', { de: 'otro-distinto@ajeno.test' }), token: TOKEN, fetchImpl });
  assert.equal(otro.ok, false, 'cambiar el remitente declarado no estrena un cupo nuevo');
  assert.equal(llamadas.length, 1);
});

test('el freno POR MINUTO del riel también alcanza al relé', async () => {
  const { e } = await casa({ a2a: { day_max: 10_000 } });
  const { fetchImpl } = espia();
  let ultimo = { ok: true };
  for (let i = 0; i < FIANZA_A2A.porMinuto + 1 && ultimo.ok; i++) {
    ultimo = await e.a2aIn({ cuerpo: pedido('a2a:ztds.ai'), token: TOKEN, fetchImpl });
  }
  assert.equal(ultimo.ok, false, `el riel aguantó más de ${FIANZA_A2A.porMinuto} relés en un minuto`);
  assert.equal(ultimo.code, 429);
  assert.ok(ultimo.retry_after > 0, 'un 429 sin retry_after no le dice al otro cuándo volver');
});

test('la perilla está CABLEADA en el worker y es SEPARADA de la de la entrada', () => {
  // Una perilla que el adaptador no lee no se puede encender nunca, y el relé quedaría muerto en
  // producción con 17 pruebas en verde. Lo que se afirma es lo que el despliegue de verdad lee.
  assert.match(worker, /rele: cfg\('A2A_RELE'\) === 'on'/);
  assert.ok(!/A2A_IN'\) === 'on'[^\n]*rele/.test(worker), 'la del relé no cuelga de la de la entrada');
  // Y ENCENDIDA en el archivo que se despliega: Nicholas la aprobó el 3-dic-2026. Lo que la
  // prueba sostiene ahora no es «está apagada», es que el valor sea exactamente el que él aprobó:
  // si alguien la cambia o la borra, el diff lo dice.
  const toml = fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /^NYX5_A2A_RELE = "on"$/m, 'el relé lo encendió Nicholas el 3-dic; si se apaga, que se vea');
});
