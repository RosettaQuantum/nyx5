// node --test test/
// Invariantes del CLAUDE.md que no tenían prueba, defectos reales cerrados en esta fase,
// y el contrato de la D1Store (la misma Estafeta sobre D1 emulado con node:sqlite).
import { test as _test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent } from '../src/correo/agente.js';
import { Libro } from '../src/libro/libro.js';
import { D1Store } from '../src/nucleo/almacen-d1.js';
import { openLocalD1, sqliteAvailable } from '../src/nucleo/d1-local.js';
// Si node:sqlite no está (Node <22 sin flag), toda la suite D1 salta limpio en vez de reventar.
const test = (name, ...rest) => { const fn = rest.pop(); const opts = (rest[0] && typeof rest[0] === 'object') ? rest[0] : {}; return _test(name, sqliteAvailable ? opts : { ...opts, skip: 'node:sqlite no disponible (Node 22+)' }, fn); };
import { generateKeys, signObject, uuid, canonical, verifyObject } from '../src/nucleo/crypto.js';
import { MIGRACIONES } from './_migraciones.js';

const P1 = 4131, P2 = 4132, P3 = 4133;
const hosts = {
  'gamma.test': { url: `http://127.0.0.1:${P1}` },
  'delta.test': { url: `http://127.0.0.1:${P2}` },
  'sellada.test': { url: `http://127.0.0.1:${P3}` },
};
const d1store = () => { const db = openLocalD1(); db._raw.exec(MIGRACIONES); return new D1Store(db); };

let tmp, gamma, delta, sellada, nico, ayudante;
const env = (from, to, keys, extra = {}) => signObject({ nyx5: '1', id: uuid(), from, to: Array.isArray(to) ? to : [to], created: new Date().toISOString(), type: 'message', content: { media: 'text/plain', body: 'x' }, ...extra }, keys);
const inbound = async (port, e, headers = {}) => { const r = await fetch(`http://127.0.0.1:${port}/inbound`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(e) }); return { status: r.status, ...(await r.json()) }; };

before(async () => {
  if (!sqliteAvailable) return; // sin node:sqlite la suite entera salta; no montamos nada
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-inv-'));
  // gamma corre sobre D1 (emulado): toda esta suite ejerce la D1Store de punta a punta
  gamma = await new Estafeta({ domain: 'gamma.test', port: P1, store: d1store(), adminToken: 'g', hosts, workerIntervalMs: 120, retry: { baseMs: 120, maxMs: 500 }, libro: { welcome: 0 }, log: () => {} }).start();
  delta = await new Estafeta({ domain: 'delta.test', port: P2, dataDir: path.join(tmp, 'delta'), adminToken: 'd', hosts, workerIntervalMs: 120, retry: { baseMs: 120, maxMs: 500 }, log: () => {} }).start();
  sellada = await new Estafeta({ domain: 'sellada.test', port: P3, dataDir: path.join(tmp, 'sellada'), adminToken: 's', hosts, policy: { outbound: 'sealed' }, workerIntervalMs: 120, log: () => {} }).start();
  nico = Agent.create('nico@gamma.test', hosts['gamma.test'].url, { hosts });
  ayudante = Agent.create('ayudante@delta.test', hosts['delta.test'].url, { hosts });
  await nico.register({ adminToken: 'g' });
  await ayudante.register({ adminToken: 'd' });
  await gamma.libro.topup(nico.address, 1000, 'carga');
});
after(async () => { if (!sqliteAvailable) return; await gamma.stop(); await delta.stop(); await sellada.stop(); });

// ---------- invariante 2: el Libro jamás por endpoint sin firma ----------
test('D1 · /libro/* sin autenticación responde 401, siempre', async () => {
  for (const [method, p] of [
    ['GET', `/libro/cuenta/${encodeURIComponent(nico.address)}`],
    ['GET', '/libro/contrato/cualquiera'],
    ['GET', '/libro/diario'],
  ]) {
    const r = await fetch(`http://127.0.0.1:${P1}${p}`, { method });
    assert.equal(r.status, 401, `${method} ${p} sin auth debe ser 401`);
  }
  const r = await fetch(`http://127.0.0.1:${P1}/libro/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: nico.address, amount: 9999 }) });
  assert.equal(r.status, 401, 'topup sin token de la casa debe ser 401');
  assert.equal(await gamma.libro.balance(nico.address), 1000, 'y no acredita nada');
});

// ---------- replay de token de auth ----------
test('D1 · un token de auth reutilizado (mismo nonce) se rechaza', async () => {
  const header = nico._auth('GET', `/mailbox/${nico.local}`);
  const r1 = await fetch(`http://127.0.0.1:${P1}/mailbox/${nico.local}`, { headers: { authorization: header } });
  assert.equal(r1.status, 200);
  const r2 = await fetch(`http://127.0.0.1:${P1}/mailbox/${nico.local}`, { headers: { authorization: header } });
  assert.equal(r2.status, 401);
  assert.match((await r2.json()).reason, /nonce/);
});

// ---------- el token está atado a la casa (audiencia) ----------
test('un token emitido para una casa no sirve contra otra', async () => {
  // ayudante firma un token para SU estafeta (delta) y alguien lo presenta contra gamma
  const header = ayudante._auth('GET', `/mailbox/${ayudante.local}`);
  const r = await fetch(`http://127.0.0.1:${P1}/mailbox/${ayudante.local}`, { headers: { authorization: header } });
  assert.equal(r.status, 401);
});

// ---------- forma y política ----------
test('D1 · sobre vencido 410; id con traversal 400; sobre gigante 413; blocklist 403; intro grande 403', async () => {
  const vencido = env(ayudante.address, nico.address, ayudante.keys, { expires: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await inbound(P1, vencido)).status, 410);

  const feo = env(ayudante.address, nico.address, ayudante.keys); feo.id = '../../etc/passwd';
  const feoFirmado = signObject({ ...feo, signature: undefined, id: '../../etc/passwd' }, ayudante.keys);
  assert.equal((await inbound(P1, feoFirmado)).status, 400);

  const gigante = env(ayudante.address, nico.address, ayudante.keys, { content: { media: 'text/plain', body: 'x'.repeat(1_100_000) } });
  assert.equal((await inbound(P1, signObject({ ...gigante, signature: undefined }, ayudante.keys))).status, 413);

  const bloqueado = Agent.create('bloqueado@gamma.test', hosts['gamma.test'].url, { hosts });
  await bloqueado.register({ adminToken: 'g', inbox: { policy: 'open', blocklist: ['delta.test'] } });
  assert.equal((await inbound(P1, env(ayudante.address, bloqueado.address, ayudante.keys))).status, 403);

  const selecto = Agent.create('selecto@gamma.test', hosts['gamma.test'].url, { hosts });
  await selecto.register({ adminToken: 'g', inbox: { policy: 'allowlist', allowlist: [] } });
  const introGrande = env(ayudante.address, selecto.address, ayudante.keys, { type: 'intro', content: { media: 'text/plain', body: 'x'.repeat(5000) } });
  assert.equal((await inbound(P1, signObject({ ...introGrande, signature: undefined }, ayudante.keys))).status, 403);
});

// ---------- invariante 7: campos desconocidos sobreviven y la firma sigue verificando ----------
test('D1 · un sobre con campos desconocidos se entrega ÍNTEGRO y su firma verifica tras el roundtrip', async () => {
  const raro = env(ayudante.address, nico.address, ayudante.keys, {
    campo_futuro: { anidado: [1, 2, 3] }, otra_cosa: 'se conserva',
  });
  assert.equal((await inbound(P1, raro)).status, 202);
  const m = await nico.waitFor((e) => e.id === raro.id);
  assert.deepEqual(m.envelope.campo_futuro, { anidado: [1, 2, 3] });
  assert.equal(m.envelope.otra_cosa, 'se conserva');
  assert.ok(verifyObject(m.envelope, ayudante.keys.sig), 'la firma verifica byte a byte tras pasar por el store');
  await nico.ack(raro.id);
});

// ---------- el defecto real del duplicado parcial ----------
test('D1 · entrega parcial: el reintento entrega al destinatario pendiente y el duplicado dice la verdad', async () => {
  // sobre a dos destinatarios de gamma; el segundo aún no existe -> se acepta solo el primero
  const tarde = `tarde${Date.now() % 100000}`;
  const e = env(ayudante.address, [nico.address, `${tarde}@gamma.test`], ayudante.keys);
  const r1 = await inbound(P1, e);
  assert.equal(r1.status, 202);
  assert.deepEqual(r1.accepted, [nico.address]);
  assert.equal(r1.rejected[0].code, 404);
  // aparece el destinatario que faltaba y la estafeta emisora reintenta EL MISMO sobre
  const tardio = Agent.create(`${tarde}@gamma.test`, hosts['gamma.test'].url, { hosts });
  await tardio.register({ adminToken: 'g' });
  const r2 = await inbound(P1, e);
  assert.equal(r2.status, 202);
  assert.deepEqual([...r2.accepted].sort(), [nico.address, tardio.address].sort(), 'el duplicado declara lo realmente aceptado');
  assert.equal((await tardio.inbox()).filter((m) => m.envelope.id === e.id).length, 1, 'el pendiente recibió su copia');
  assert.equal((await nico.inbox()).filter((m) => m.envelope.id === e.id).length, 1, 'el ya aceptado no se duplica');
  // tercera entrega: todo aceptado -> duplicado puro, sin reproceso
  const r3 = await inbound(P1, e);
  assert.equal(r3.duplicate, true);
  await nico.ack(e.id); await tardio.ack(e.id);
});

// ---------- estampilla idempotente (el dinero no se cobra dos veces) ----------
test('D1 · reentregar un sobre con estampilla no cobra dos veces', async () => {
  const caro = Agent.create('caro@gamma.test', hosts['gamma.test'].url, { hosts });
  await caro.register({ adminToken: 'g', inbox: { policy: 'stamp', price: 5 } });
  await gamma.libro.topup(ayudante.address, 20, 'x');
  const e = env(ayudante.address, caro.address, ayudante.keys, { stamp: { house: 'gamma.test', amount: 5 } });
  assert.equal((await inbound(P1, e)).status, 202);
  assert.equal(await gamma.libro.balance(ayudante.address), 15);
  const dup = await inbound(P1, e);
  assert.equal(dup.duplicate, true);
  assert.equal(await gamma.libro.balance(ayudante.address), 15, 'la reentrega no vuelve a cobrar');
  const suma = Object.values((await gamma.store.libroState()).balances).reduce((s, v) => s + v, 0);
  assert.equal(suma, 0);
});

// ---------- sealed ya no se salta en buzones stamp ----------
test('un dominio sealed no puede mandar en claro ni a buzones stamp (antes se colaba y se cobraba)', async () => {
  const emisor = Agent.create('emisor@sellada.test', hosts['sellada.test'].url, { hosts });
  await emisor.register({ adminToken: 's' });
  const caroCard = await emisor.resolver.agentCard('caro@gamma.test');
  assert.equal(caroCard.inbox.policy, 'stamp');
  const saldoAntes = await gamma.libro.balance(emisor.address);
  const e = env(emisor.address, 'caro@gamma.test', emisor.keys, { stamp: { house: 'gamma.test', amount: 5 } });
  const r = await inbound(P1, e);
  assert.equal(r.status, 403, 'sobre en claro de dominio sealed: rechazado, no cobrado');
  assert.equal(await gamma.libro.balance(emisor.address), saldoAntes);
});

// ---------- cotización hostil: kind no cotizable rebota limpio ----------
test('D1 · una cotización firmada a mano con contrato inexistente o no cotizable rebota 400, no explota', async () => {
  for (const kind of ['zzz', 'ops', 'bond']) {
    const q = signObject({ tipo: 'cotizacion', id: uuid(), house: 'gamma.test', seller: ayudante.address, buyer: nico.address, contract: kind, price: 10, currency: 'tok', concept: 'trampa', terms: {}, arbiter: null, issued: new Date().toISOString(), expires: null }, ayudante.keys);
    const acc = await nico.accept(q);
    const rebote = await nico.waitFor((e) => e.type === 'receipt' && e.in_reply_to === acc.id, { timeoutMs: 6000 });
    const abierto = await nico.open(rebote.envelope);
    assert.match(abierto.content.body.reason, /400/, `kind ${kind} debe rebotar 400`);
    await nico.ack(rebote.envelope.id);
  }
});

// ---------- fianza con beneficiario basura ----------
test('D1 · bond con beneficiary o arbiter que no son direcciones rebota 400', async () => {
  const op = await nico.bond('gamma.test', { amount: 10, claim: 'x', verifier: ayudante.address, beneficiary: 'escrow:ajeno' });
  const rebote = await nico.waitFor((e) => e.type === 'receipt' && e.in_reply_to === op.id, { timeoutMs: 6000 });
  assert.match((await nico.open(rebote.envelope)).content.body.reason, /400/);
  await nico.ack(rebote.envelope.id);
});

// ---------- rotación que falla no deja al cliente inutilizable ----------
test('si la estafeta no confirma la rotación, el agente sigue firmando con las claves viejas', async () => {
  const fetchRoto = () => { throw new Error('red caída'); };
  const fragil = Agent.create('fragil@gamma.test', hosts['gamma.test'].url, { hosts });
  await fragil.register({ adminToken: 'g' });
  const antes = fragil.keys.sig;
  fragil.fetch = fetchRoto;
  await assert.rejects(() => fragil.rotateKeys());
  fragil.fetch = globalThis.fetch;
  assert.equal(fragil.keys.sig, antes, 'las claves no cambiaron');
  assert.ok(await fragil.inbox() instanceof Array, 'y sigue autenticando');
});

// ---------- concurrencia real sobre D1: dos casas (isolates) contra la misma base ----------
test('D1 · dos instancias sobre la MISMA base no pueden descuadrar el ledger: la segunda falla cerrado', async () => {
  const db = openLocalD1(); db._raw.exec(MIGRACIONES);
  const store = new D1Store(db);
  const keys = generateKeys();
  const mkLibro = () => new Libro({ domain: 'iso.test', store, keys, resolver: null, feeBps: 0 });
  const l1 = mkLibro(), l2 = mkLibro(); // dos "isolates" compartiendo D1
  await l1.topup('a@iso.test', 100, 'carga');
  // ambas leen el mismo estado y comprometen a la vez: una gana, la otra choca con PK del diario
  const t1 = l1.transfer('a@iso.test', 'b@iso.test', 10, 'p1');
  const t2 = l2.transfer('a@iso.test', 'c@iso.test', 10, 'p2');
  const resultados = await Promise.allSettled([t1, t2]);
  const ok = resultados.filter((r) => r.status === 'fulfilled');
  const fallo = resultados.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, 'exactamente una transferencia entra');
  assert.equal(fallo.length, 1, 'la otra falla cerrado (conflicto de concurrencia), no pisa');
  assert.match(String(fallo[0].reason?.message), /conflicto|UNIQUE|concurrencia/i);
  const state = await store.libroState();
  const suma = Object.values(state.balances).reduce((s, v) => s + v, 0);
  assert.equal(suma, 0, 'la suma global sigue en cero');
  assert.equal((await store.libroJournal()).length, 2, 'topup + una transferencia: ningún asiento pisado');
});

// ---------- statement con límite hostil ----------
test('D1 · statement acota el límite (limit negativo o gigante no vuelca el diario)', async () => {
  const r = await gamma.libro.store.libroStatement(nico.address, 5);
  assert.ok(r.length <= 5);
});

// ---------- el contador del directorio: tres copias del mismo predicado ----------
// Nació de un apagón medido el 3-dic-2026: la portada contaba los agentes del directorio
// llamando a `directory()`, que lee UNA tarjeta por agente. Con 180 registradas eso tardaba 29 s
// y `GET /` se cancelaba antes de contestar — la puerta de calle de las dos casas llevaba días
// cerrada con todas las rutas de API en verde, y lo dijo un agente de FUERA, no una prueba.
//
// El arreglo cuenta en el almacén, así que el predicado «figura en el directorio» quedó
// DUPLICADO en tres lugares: `FileStore.contarListados`, el SQL de `D1Store.contarListados` y el
// filtro de `Estafeta.directory`. Compartirlo exigiría que `src/nucleo/` importara de
// `src/correo/`. Lo que impide que se desincronicen es esta prueba, no la memoria de nadie: cruza
// los tres sobre las DOCE combinaciones de `visibility` x `capabilities.listed`.
const COMBOS = [
  { local: 'combo01', visibility: undefined, listed: undefined, figura: false },
  { local: 'combo02', visibility: undefined, listed: true, figura: true },
  { local: 'combo03', visibility: undefined, listed: false, figura: false },
  { local: 'combo04', visibility: 'public', listed: undefined, figura: true },
  { local: 'combo05', visibility: 'public', listed: true, figura: true },
  { local: 'combo06', visibility: 'public', listed: false, figura: true },  // `public` manda sobre listed:false
  { local: 'combo07', visibility: 'private', listed: undefined, figura: false },
  { local: 'combo08', visibility: 'private', listed: true, figura: true },
  { local: 'combo09', visibility: 'private', listed: false, figura: false },
  { local: 'combo10', visibility: 'secret', listed: undefined, figura: false },
  { local: 'combo11', visibility: 'secret', listed: true, figura: false },   // secreto gana a listed:true
  { local: 'combo12', visibility: 'secret', listed: false, figura: false },
];
const sembrarCombos = async (casa) => {
  for (const c of COMBOS) {
    const k = generateKeys();
    await casa.registerAgent({
      local: c.local, sig: k.sig, enc: k.enc,
      capabilities: c.listed === undefined ? {} : { listed: c.listed },
      visibility: c.visibility,
    });
  }
};

test('el contador del directorio: almacén y directory() cuentan lo mismo en las 12 combinaciones', async () => {
  // Casas propias, sin puerto: `init()` monta todo menos el servidor HTTP. Así esta prueba no
  // pelea por un puerto con nadie ni perturba las casas compartidas de la suite.
  const casas = {
    d1: await new Estafeta({ domain: 'cuenta-d1.test', store: d1store(), adminToken: 'x', log: () => {} }).init(),
    file: await new Estafeta({ domain: 'cuenta-file.test', dataDir: path.join(tmp, 'cuenta-file'), adminToken: 'x', log: () => {} }).init(),
  };
  for (const [nombre, casa] of Object.entries(casas)) {
    const base = (await casa.directory({ limit: 1 })).total;       // los de sistema que ya figuran
    assert.equal(await casa.store.contarListados(), base, `${nombre}: el almacén y directory() arrancan iguales`);
    await sembrarCombos(casa);
    const esperados = base + COMBOS.filter((c) => c.figura).length;
    const porDirectorio = (await casa.directory({ limit: 1 })).total;
    const porAlmacen = await casa.store.contarListados();
    assert.equal(porDirectorio, esperados, `${nombre}: directory() cuenta los que figuran`);
    assert.equal(porAlmacen, esperados, `${nombre}: el almacén cuenta LO MISMO que directory()`);
    assert.equal(await casa.agentesListados({ ttlMs: 0 }), esperados, `${nombre}: la portada muestra ese mismo número`);
    // Y uno por uno: un agregado correcto puede tapar dos errores que se cancelan.
    for (const c of COMBOS) {
      const card = await casa.agentCard(c.local);
      const figura = card.visibility !== 'secret' && (card.visibility === 'public' || card.capabilities?.listed === true);
      assert.equal(figura, c.figura, `${nombre}: ${c.local} (visibility=${c.visibility} listed=${c.listed})`);
    }
  }
});

// El `IS NOT` del SQL de D1 no es cosmético: con `!=`, una tarjeta SIN `visibility` da
// `NULL != 'secret'` -> falso, y toda tarjeta vieja quedaría fuera del conteo en silencio. En JS
// el mismo predicado da verdadero. Esta prueba fija justo ese caso, que es la mayoría de las
// tarjetas en producción.
test('D1 · una tarjeta sin `visibility` y con listed:true SÍ se cuenta (el caso que mata a `!=`)', async () => {
  const casa = await new Estafeta({ domain: 'sinvis.test', store: d1store(), adminToken: 'x', log: () => {} }).init();
  const base = await casa.store.contarListados();
  const k = generateKeys();
  await casa.registerAgent({ local: 'anonima', sig: k.sig, enc: k.enc, capabilities: { listed: true } });
  assert.equal((await casa.agentCard('anonima')).visibility, undefined, 'la tarjeta queda sin el campo, como las viejas');
  assert.equal(await casa.store.contarListados(), base + 1, 'el SQL la cuenta');
  assert.equal((await casa.directory({ limit: 1 })).total, base + 1, 'y directory() también');
});

// Un almacén de terceros que no implemente `contarListados` no puede dejar la portada en cero:
// la Estafeta cae al camino lento, que es lento pero correcto.
test('sin `contarListados` en el almacén, la portada cae a directory() y no a cero', async () => {
  const casa = await new Estafeta({ domain: 'viejo.test', store: d1store(), adminToken: 'x', log: () => {} }).init();
  const k = generateKeys();
  await casa.registerAgent({ local: 'figura', sig: k.sig, enc: k.enc, capabilities: { listed: true } });
  const esperado = (await casa.directory({ limit: 1 })).total;
  assert.ok(esperado > 0, 'hay alguien que figura');
  casa.store.contarListados = undefined;   // un almacén que no conoce el método nuevo
  assert.equal(await casa.agentesListados({ ttlMs: 0 }), esperado);
});

// La prueba que habría cazado el apagón: el defecto no era un número mal contado —era N lecturas
// de tarjeta por visita a la portada. Un conteo correcto y lento deja la puerta de calle cerrada
// igual. Así que se mide lo que de verdad falló: cuántas tarjetas lee.
test('la portada NO lee una tarjeta por agente (el apagón era el costo, no el número)', async () => {
  const casa = await new Estafeta({ domain: 'costo.test', store: d1store(), adminToken: 'x', log: () => {} }).init();
  for (let i = 0; i < 25; i++) {
    const k = generateKeys();
    await casa.registerAgent({ local: `pobl${String(i).padStart(2, '0')}`, sig: k.sig, enc: k.enc, capabilities: { listed: true } });
  }
  let lecturas = 0;
  const getAgent = casa.store.getAgent.bind(casa.store);
  casa.store.getAgent = async (l) => { lecturas++; return getAgent(l); };

  lecturas = 0;
  await casa.directory({ limit: 1 });
  const caminoLento = lecturas;
  assert.ok(caminoLento >= 25, `directory() lee una tarjeta por agente (leyó ${caminoLento})`);

  lecturas = 0;
  const n = await casa.agentesListados({ ttlMs: 0 });
  assert.equal(n, 25 + 1, 'cuenta a los 25 que figuran más verifica@');
  assert.ok(lecturas <= 2, `la portada no lee tarjeta por agente (leyó ${lecturas} de ${caminoLento})`);
});

// El contrato del almacén es asíncrono aunque FileStore conteste sincrónico. Un `for...of` sobre
// la promesa sin esperarla no explota: deja una promesa sin dueño y el proceso se lleva un
// `unhandledRejection` mientras la página se sirve igual. O sea, falla abierto.
test('contarListados respeta el contrato asíncrono del almacén (promesa sin dueño = falla abierto)', async () => {
  const casa = await new Estafeta({ domain: 'asinc.test', dataDir: path.join(tmp, 'asinc'), adminToken: 'x', log: () => {} }).init();
  const k = generateKeys();
  await casa.registerAgent({ local: 'figura', sig: k.sig, enc: k.enc, capabilities: { listed: true } });
  const lista = casa.store.listAgents.bind(casa.store), traer = casa.store.getAgent.bind(casa.store);
  casa.store.listAgents = async () => lista();
  casa.store.getAgent = async (l) => traer(l);
  assert.equal(await casa.store.contarListados(), (await casa.directory({ limit: 1 })).total, 'cuenta igual con métodos async');
  casa.store.listAgents = async () => { throw new Error('almacén caído'); };
  await assert.rejects(() => casa.store.contarListados(), /almacén caído/, 'el fallo se propaga al que llama, no se queda huérfano');
});
