// node --test test/
// NX-RED-7 · LA MITAD DE ENTRADA del riel (3-dic-2026). Medido contra producción ese día: la única
// ruta A2A de la casa era `POST /a2a/out` y `/.well-known/agent-card.json` daba 404. O sea que el
// riel iba en UN SOLO SENTIDO: nosotros les hablábamos; ellos no nos podían ni encontrar.
//
// Esta suite fija la puerta nueva, que es la única superficie de la casa donde un DESCONOCIDO
// escribe en el buzón de un agente. Lo que prueba, y por qué cada cosa:
//   - **El hecho que decide el guardia**: un pedido A2A no viene firmado. Así que `urn:nyx5:from`
//     es una DECLARACIÓN y jamás abre una puerta; lo único verificable es un token que la casa
//     emitió. Una lista blanca por dominio del remitente sería un guardia que miente.
//   - apagada por defecto, y encendida sin token y sin `in_open` sigue CERRADA: encender el riel no
//     es decidir quién pasa, y cuando las dos cosas no se dijeron, falla cerrado;
//   - **la política del buzón manda también acá**. Es la lección del correo sin volver a pagarla: si
//     esta puerta no pasara por la política, un buzón con precio o con lista cerrada quedaría
//     abierto por la puerta de al lado;
//   - la tarjeta NO se publica si la entrada está apagada: publicar un endpoint que contesta 503 es
//     prometerle algo que no existe a alguien que nos va a escribir una vez y no dos;
//   - lo que entra va SIN FIRMA, marcado, y con `sender_verified: false` explícito;
//   - la respuesta es JSON-RPC de la generación del que preguntó, y el HTTP la acompaña: un 403 con
//     200 encima lo lee un humano y lo cuenta como entregado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent } from '../src/correo/agente.js';
import {
  EXT_A2A_IN, MEDIA_A2A_IN, META_PARA, META_DE, RUTA_ENTRADA, RUTA_TARJETA_CASA,
  tarjetaDeLaCasa, leerPedidoA2A, ENTRADA_A2A, METODO_NO_EXISTE,
} from '../src/correo/riel-a2a.js';

const P0 = 4600, P1 = 4601, P2 = 4602, P3 = 4603, P4 = 4604, P5 = 4605, P6 = 4606, P7 = 4607, P8 = 4608, P9 = 4609, P10 = 4610, P11 = 4611, P12 = 4612, P13 = 4613, P14 = 4614;
const TOKEN = 'invitacion-de-prueba-0001';

async function casa(p, { a2a = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-a2a-in-'));
  const dom = `d${p}.test`;
  const e = new Estafeta({
    domain: dom, port: p, dataDir: path.join(tmp, dom), adminToken: 't',
    publicUrl: `http://127.0.0.1:${p}`, hosts: { [dom]: { url: `http://127.0.0.1:${p}` } },
    workerIntervalMs: 60, retry: { baseMs: 60, maxMs: 200 },
    libro: { feePct: 0, welcome: 0 }, eventos: true,
    a2a: { enabled: true, in: true, in_tokens: [TOKEN], ...a2a }, log: () => {},
  });
  await e.start();
  return { e, dom, url: `http://127.0.0.1:${p}` };
}
const alta = async (e, dom, url, local = 'marta', opts = {}) => {
  const bot = Agent.create(`${local}@${dom}`, url, { hosts: { [dom]: { url } } });
  await bot.register({ adminToken: 't', ...opts });
  return bot;
};
// Un pedido A2A como lo manda un cliente de verdad, en las dos generaciones.
const pedido03 = (para, texto = 'hola desde fuera', extra = {}) => ({
  jsonrpc: '2.0', id: 7, method: 'message/send',
  params: { message: { kind: 'message', messageId: `m-${Math.random()}`, role: 'user', parts: [{ kind: 'text', text: texto }], metadata: { [META_PARA]: para, ...extra } } },
});
const pedido10 = (para, texto = 'hola 1.0') => ({
  jsonrpc: '2.0', id: 8, method: 'SendMessage',
  params: { message: { messageId: `m-${Math.random()}`, role: 'ROLE_USER', parts: [{ text: texto }], metadata: { [META_PARA]: para } } },
});

// ---------- el lector del pedido ----------
test('lee las DOS generaciones, y nada más que los dos métodos que existen', () => {
  assert.equal(leerPedidoA2A(pedido03('x@y.test')).gen, '0.3');
  assert.equal(leerPedidoA2A(pedido10('x@y.test')).gen, '1.0');
  const malo = leerPedidoA2A({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.match(malo.reason, /metodo_desconocido/);
  assert.equal(malo.codigo, METODO_NO_EXISTE, 'el mismo -32601 que nosotros sabemos leer del otro lado');
});

test('falla CERRADO ante todo lo que no se entiende, con razón nombrada', () => {
  for (const [cuerpo, razon] of [
    [null, /pedido_no_es_objeto/],
    [[], /pedido_no_es_objeto/],
    [{ method: 'message/send' }, /jsonrpc_no_es_2\.0/],
    [{ jsonrpc: '2.0', method: 'message/send', params: {} }, /sin_mensaje/],
    [{ jsonrpc: '2.0', method: 'message/send', params: { message: { parts: [] } } }, /mensaje_sin_texto/],
    [{ jsonrpc: '2.0', method: 'message/send', params: { message: { parts: [{ kind: 'text', text: '   ' }] } } }, /mensaje_sin_texto/],
  ]) {
    assert.match(leerPedidoA2A(cuerpo).reason, razon, JSON.stringify(cuerpo));
  }
});

test('`urn:nyx5:from` se lee como DECLARADO y nunca como verificado', () => {
  const p = leerPedidoA2A(pedido03('m@d.test', 'x', { [META_DE]: 'Alguien@Ajena.TEST' }));
  assert.equal(p.de_declarado, 'alguien@ajena.test');
  assert.equal(Object.hasOwn(p, 'de_verificado'), false, 'no existe tal campo: no hay nada que verificar');
});

// ---------- la tarjeta de la casa ----------
test('la tarjeta declara las DOS generaciones y apunta a la ruta de entrada', () => {
  const t = tarjetaDeLaCasa({ domain: 'nyx5.com' });
  assert.equal(t.url, `https://nyx5.com${RUTA_ENTRADA}`);
  assert.deepEqual(t.supportedInterfaces.map((i) => i.protocol_version).sort(), ['0.3', '1.0']);
  for (const i of t.supportedInterfaces) assert.equal(i.transport, 'JSONRPC');
  assert.match(t.description, new RegExp(META_PARA), 'la tarjeta tiene que DECIR cómo se nombra al destinatario');
  assert.equal(tarjetaDeLaCasa({ domain: '' }), null);
});

test('la tarjeta NO se publica si la entrada está apagada', async (t) => {
  const { e, url } = await casa(P0, { a2a: { in: false } });
  t.after(() => e.stop());
  const r = await fetch(`${url}${RUTA_TARJETA_CASA}`);
  assert.equal(r.status, 404, 'publicar un endpoint que contesta 503 es prometer lo que no existe');
});

test('con la entrada encendida, la tarjeta se sirve y nombra esta casa', async (t) => {
  const { e, dom, url } = await casa(P1);
  t.after(() => e.stop());
  const r = await fetch(`${url}${RUTA_TARJETA_CASA}`);
  assert.equal(r.status, 200);
  const card = await r.json();
  assert.equal(card.url, `https://${dom}${RUTA_ENTRADA}`);
  assert.equal(card.preferredTransport, 'JSONRPC');
});

// ---------- la puerta ----------
test('apagada por defecto: 503 «la casa no ofrece esto», no 403 «tú no puedes»', async (t) => {
  const { e, dom, url } = await casa(P2, { a2a: { in: false } });
  t.after(() => e.stop());
  await alta(e, dom, url);
  const r = await e.a2aIn({ cuerpo: pedido03(`marta@${dom}`), token: TOKEN });
  assert.equal(r.code, 503);
  assert.match(r.reason, /does not accept messages from foreign rails/);
  // Y por HTTP igual, con la forma JSON-RPC que el otro lado sabe leer.
  const h = await fetch(`${url}${RUTA_ENTRADA}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pedido03(`marta@${dom}`)) });
  assert.equal(h.status, 503);
  assert.equal((await h.json()).error.code, -32004);
});

test('encendida SIN token y SIN in_open sigue cerrada: falla cerrado', async (t) => {
  const { e, dom, url } = await casa(P3, { a2a: { in_tokens: [] } });
  t.after(() => e.stop());
  await alta(e, dom, url);
  const r = await e.a2aIn({ cuerpo: pedido03(`marta@${dom}`) });
  assert.equal(r.code, 403);
  assert.match(r.reason, /by invitation/);
});

test('el token entra por el camino O por Bearer; uno equivocado no entra', async (t) => {
  const { e, dom, url } = await casa(P4);
  t.after(() => e.stop());
  await alta(e, dom, url);
  const porCamino = await fetch(`${url}${RUTA_ENTRADA}/${encodeURIComponent(TOKEN)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pedido03(`marta@${dom}`)) });
  assert.equal(porCamino.status, 200);
  const porBearer = await fetch(`${url}${RUTA_ENTRADA}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(pedido03(`marta@${dom}`)) });
  assert.equal(porBearer.status, 200);
  const malo = await fetch(`${url}${RUTA_ENTRADA}/otro-token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pedido03(`marta@${dom}`)) });
  assert.equal(malo.status, 403);
});

test('DECLARAR un remitente no abre nada: sin token sigue siendo 403', async (t) => {
  const { e, dom, url } = await casa(P5, { a2a: { in_tokens: [] } });
  t.after(() => e.stop());
  await alta(e, dom, url);
  // Si esto pasara, la puerta la abriría una cadena de texto que escribe el que golpea.
  for (const quien of [`marta@${dom}`, 'nicholas@nyx5.com', 'admin@localhost', `casa@${dom}`]) {
    const r = await e.a2aIn({ cuerpo: pedido03(`marta@${dom}`, 'x', { [META_DE]: quien }) });
    assert.equal(r.code, 403, `declarar ser ${quien} abrió la puerta`);
  }
});

// ---------- el destinatario ----------
test('sin `urn:nyx5:to` no se adivina a quién, y el error DICE cómo se nombra', async (t) => {
  const { e, dom, url } = await casa(P6);
  t.after(() => e.stop());
  await alta(e, dom, url);
  const sinPara = { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { kind: 'message', messageId: 'z', role: 'user', parts: [{ kind: 'text', text: 'hola' }] } } };
  const r = await e.a2aIn({ cuerpo: sinPara, token: TOKEN });
  assert.equal(r.code, 400);
  assert.match(r.reason, new RegExp(META_PARA.replace(/:/g, ':')));
  assert.match(r.reason, new RegExp(dom), 'y dice el dominio de ESTA casa, no uno de ejemplo');
});

test('un destinatario de otra casa o inexistente no entra', async (t) => {
  const { e, dom, url } = await casa(P7);
  t.after(() => e.stop());
  await alta(e, dom, url);
  const ajeno = await e.a2aIn({ cuerpo: pedido03('alguien@otra-casa.test'), token: TOKEN });
  assert.equal(ajeno.code, 400);
  assert.match(ajeno.reason, /not d/);
  const nadie = await e.a2aIn({ cuerpo: pedido03(`fantasma@${dom}`), token: TOKEN });
  assert.equal(nadie.code, 404);
});

// ---------- LA LECCIÓN DEL CORREO ----------
test('LA POLÍTICA DEL BUZÓN MANDA ACÁ TAMBIÉN: la puerta nueva no la saltea', async (t) => {
  const { e, dom, url } = await casa(P8);
  t.after(() => e.stop());
  await alta(e, dom, url, 'abierta', { inbox: { policy: 'open' } });
  await alta(e, dom, url, 'cerrada', { inbox: { policy: 'allowlist', allowlist: [`abierta@${dom}`] } });
  await alta(e, dom, url, 'trabajo', { inbox: { policy: 'pow', pow_bits: 8 } });
  await alta(e, dom, url, 'cobra', { inbox: { policy: 'stamp', price: 25 } });

  assert.equal((await e.a2aIn({ cuerpo: pedido03(`abierta@${dom}`), token: TOKEN })).code, 202);
  // Una lista blanca NO se puede evaluar sin remitente verificable: falla cerrado, no abierto.
  const lista = await e.a2aIn({ cuerpo: pedido03(`cerrada@${dom}`), token: TOKEN });
  assert.equal(lista.code, 403);
  assert.match(lista.reason, /no verifiable sender/);
  const pow = await e.a2aIn({ cuerpo: pedido03(`trabajo@${dom}`), token: TOKEN });
  assert.equal(pow.code, 403);
  // Y el que COBRA sigue cobrando: 402, con su precio. Ése era el agujero exacto del correo.
  const cobra = await e.a2aIn({ cuerpo: pedido03(`cobra@${dom}`), token: TOKEN });
  assert.equal(cobra.code, 402);
  assert.match(cobra.reason, /charges \d+ tok/);
});

// ---------- lo que entra al buzón ----------
test('entra SIN FIRMA, marcado, y con `sender_verified: false` escrito', async (t) => {
  const { e, dom, url } = await casa(P9);
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aIn({ cuerpo: pedido03(bot.address, 'el texto de fuera', { [META_DE]: 'quien@ajena.test' }), token: TOKEN });
  assert.equal(r.code, 202);

  const buzon = await bot.inbox();
  const uno = buzon.find((m) => (m.envelope || m).id === r.envelope);
  assert.ok(uno, 'el sobre está en el buzón');
  assert.equal(uno.from_verified, false, 'no hay firma y no se finge que la haya');
  assert.equal(uno.via, 'a2a-in');
  const env = uno.envelope;
  assert.equal(env.from, `a2a@${dom}`, 'remitente de PASARELA: el de fuera no tiene dirección aquí');
  assert.equal(env.content.media, MEDIA_A2A_IN);
  assert.equal(env.content.body, 'el texto de fuera');
  const x = env.extensions[EXT_A2A_IN];
  assert.equal(x.sender_claimed, 'quien@ajena.test');
  assert.equal(x.sender_verified, false, 'el dato es que NO está verificado, no una nota al pie');
  assert.equal(x.by, 'token');
});

test('reintentar con el mismo messageId no duplica el buzón', async (t) => {
  const { e, dom, url } = await casa(P10);
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const cuerpo = pedido03(bot.address, 'una sola vez');
  const a = await e.a2aIn({ cuerpo, token: TOKEN });
  const b = await e.a2aIn({ cuerpo, token: TOKEN });
  assert.equal(a.code, 202);
  assert.equal(b.duplicate, true);
  const buzon = await bot.inbox();
  assert.equal(buzon.filter((m) => (m.envelope || m).content?.body === 'una sola vez').length, 1);
});

test('el cupo del BUZÓN protege al que recibe: nadie se lo llena desde fuera', async (t) => {
  const { e, dom, url } = await casa(P11);
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const dia = new Date().toISOString().slice(0, 10);
  const manana = (Math.floor(Date.now() / 86_400_000) + 2) * 86_400_000;
  // Se ceba el contador en el tope y se mide EL mensaje que lo cruza: llegar a 20 de verdad es
  // ruido, y el que importa es el primero que no cabe.
  await e.store.kvIncrement('a2a-in-buzon', `marta:${dia}`, manana, Date.now(), ENTRADA_A2A.porBuzonDia);
  const r = await e.a2aIn({ cuerpo: pedido03(bot.address), token: TOKEN });
  assert.equal(r.code, 429);
  assert.match(r.reason, new RegExp(`${ENTRADA_A2A.porBuzonDia} foreign messages today`));
});

// ---------- lo que se le contesta al de fuera ----------
test('la respuesta es JSON-RPC de SU generación, y el HTTP la acompaña', async (t) => {
  const { e, dom, url } = await casa(P12);
  t.after(() => e.stop());
  await alta(e, dom, url);
  const r03 = await fetch(`${url}${RUTA_ENTRADA}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pedido03(`marta@${dom}`)) });
  const j03 = await r03.json();
  assert.equal(r03.status, 200);
  assert.equal(j03.jsonrpc, '2.0');
  assert.equal(j03.id, 7);
  assert.equal(j03.result.kind, 'message', '0.3 exige `kind`');
  assert.equal(j03.result.role, 'agent');

  const r10 = await fetch(`${url}${RUTA_ENTRADA}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pedido10(`marta@${dom}`)) });
  const j10 = await r10.json();
  assert.equal(j10.id, 8);
  assert.equal(j10.result.message.role, 'ROLE_AGENT', '1.0 usa el nombre del enum');
  assert.equal(Object.hasOwn(j10.result.message, 'kind'), false, 'y 1.0 QUITÓ el discriminador');

  // Un rechazo NO viaja con 200 encima: eso lo lee un humano y lo cuenta como entregado.
  const no = await fetch(`${url}${RUTA_ENTRADA}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pedido03(`marta@${dom}`)) });
  assert.equal(no.status, 403);
  assert.equal((await no.json()).error.code, -32003);
});

// ---------- Y QUE EL DESTINATARIO LO PUEDA LEER ----------
// Esta es la prueba que faltaba el 2-dic en el riel de salida y que volvio a faltar hoy en el de
// entrada: las 17 de arriba miran el sobre en el ALMACEN, donde esta perfecto. Lo que decide si la
// pieza sirve es si el que lo recibe lo abre, y eso solo se ve corriendo el camino de `nyx5 inbox`.
test('el sobre que entra se ABRE con un cliente (el defecto del 2-dic, en la otra mitad)', async (t) => {
  const { e, dom, url } = await casa(P13);
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const texto = 'lo que escribio un desconocido por su propio riel';
  const r = await fetch(`${url}${RUTA_ENTRADA}/${TOKEN}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pedido03(bot.address, texto, { [META_DE]: 'alguien@fuera.test' })),
  });
  assert.equal(r.status, 200);

  const buzon = await bot.inbox();
  assert.equal(buzon.length, 1, 'el sobre tiene que estar en el buzon');
  // `open` es lo que corre el CLI y el puente MCP. Antes de la rama, esto tiraba
  // `GET /agents/a2a -> 404` y el cuerpo quedaba inalcanzable.
  const abierto = await bot.open(buzon[0].envelope || buzon[0]);
  assert.equal(abierto.content.body, texto, 'el cuerpo tiene que llegar legible al destinatario');
  assert.equal(abierto.content.media, MEDIA_A2A_IN);
  assert.equal(abierto.verified, false, 'y no se puede disfrazar de sobre verificado');
  assert.equal(abierto.via, 'a2a-in');
  assert.equal(abierto.from, `a2a@${dom}`, 'el remitente que se muestra es la PASARELA');
  assert.equal(abierto.a2a_in.sender_claimed, 'alguien@fuera.test', 'el dicho se conserva');
  assert.equal(abierto.a2a_in.sender_verified, false, 'al lado de su desmentido');
});

test('la rama es ESTRECHA: un sobre FIRMADO con la misma extension sigue verificandose', async (t) => {
  const { e, dom, url } = await casa(P14);
  t.after(() => e.stop());
  const marta = await alta(e, dom, url, 'marta');
  const pepe = await alta(e, dom, url, 'pepe');
  // Un agente de Nyx5 puede llevar esta extension en un sobre suyo (el invariante 7 conserva lo
  // desconocido). Si la rama mirara solo la extension, bastaria con ponerla para que `open`
  // devolviera `verified: false` SIN comprobar la firma: un sobre firmado leido como no firmado.
  await pepe.send({
    to: marta.address, type: 'message', body: 'firmado de verdad',
    extensions: { [EXT_A2A_IN]: { sender_claimed: 'me-hago-pasar@fuera.test', sender_verified: false } },
  });
  await marta.waitFor((env) => env.from === pepe.address);
  const buzon = (await marta.inbox()).filter((m) => (m.envelope || m).from === pepe.address);
  const abierto = await marta.open(buzon[0].envelope || buzon[0]);
  assert.equal(abierto.via, undefined, 'no tomo el atajo de la pasarela');
  assert.equal(abierto.verified, undefined, 'fue por el camino normal');
  assert.ok(abierto.sender, 'y resolvio la tarjeta del remitente, o sea verifico la firma');
  assert.equal(abierto.content.body, 'firmado de verdad');
});

test('el URI de la rama del cliente es el MISMO que exporta el riel', () => {
  // Dos literales iguales en dos archivos es como se desincroniza una pasarela en silencio: el dia
  // que el URI cambie en `riel-a2a.js`, `open` deja de reconocer sus propios sobres y vuelve el 404.
  const fuente = fs.readFileSync(new URL('../src/correo/agente.js', import.meta.url), 'utf8');
  assert.ok(fuente.includes(`'${EXT_A2A_IN}'`), `agente.js tiene que mirar ${EXT_A2A_IN}`);
});
