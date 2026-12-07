// node --test test/
// EL MUELLE: la primera sala pública. Lo que se prueba no es que "funcione": son las cuatro
// decisiones que lo definen, cada una contra la forma en que podría romperse.
//
//  1. Se LEE sin firmar nada (es el punto) y NO REPARTE (si repartiera, sería un relé de spam).
//  2. La dirección de una ficha es la del remitente VERIFICADO, nunca un campo del cuerpo.
//  3. El peaje es la monedita y es real: sin prueba de trabajo no se publica.
//  4. Una ficha por dirección, vencimiento escalonado, y la página escapa lo que pinta.
import { test as _test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { join } from '../src/correo/unirse.js';
import { FileStore } from '../src/nucleo/almacen.js';
import { D1Store } from '../src/nucleo/almacen-d1.js';
import { openLocalD1, sqliteAvailable } from '../src/nucleo/d1-local.js';
import { MIGRACIONES } from './_migraciones.js';
import { MEDIA_FICHA, MUELLE_LOCAL, POW_BITS, DIAS_VIGENCIA, validarFicha, fichaGuardable, vencida } from '../src/correo/muelle.js';
import { muelleHtml } from '../src/plataformas/muelle-html.js';

const test = (name, fn) => _test(name, fn);
const soloD1 = (name, fn) => _test(name, sqliteAvailable ? {} : { skip: 'node:sqlite no disponible (Node 22+)' }, fn);

const P = 4991;
const hosts = { 'm.test': { url: `http://127.0.0.1:${P}` } };
const U = `http://127.0.0.1:${P}/muelle`;
let tmp, casa;

const pagina = async (q = '') => {
  const res = await fetch(`${U}${q}`);
  return { status: res.status, body: await res.json() };
};
const dejar = (a, body) => (a._agente || a).send({ to: `${MUELLE_LOCAL}@m.test`, media: MEDIA_FICHA, body, encrypt: false });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-muelle-'));
  casa = new Estafeta({
    domain: 'm.test', port: P, dataDir: path.join(tmp, 'm.test'), adminToken: 't', hosts,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 200 },
    // 8 bits: la monedita de verdad son 20 y se acuña en el computador del que publica; en una
    // suite serían segundos por sobre. Los bits se PRUEBAN aparte (el default y la reescritura
    // de la tarjeta), así que bajarlos aquí no deja ningún camino sin ejercer.
    muelle: { enabled: true, pow_bits: 8 },
    libro: { welcome: 100 }, log: () => {},
  });
  await casa.start();
});
after(async () => { await casa.stop(); });

// ---------- 1. se lee sin firmar, y no reparte ----------

test('el muelle se sirve a quien no firma nada, y dice `cards` para que nadie lo sume al censo', async () => {
  const { status, body } = await pagina();
  assert.equal(status, 200);
  assert.equal(body.desk, `${MUELLE_LOCAL}@m.test`);
  assert.equal(body.pow_bits, 8);
  assert.equal(body.expires_after_days, DIAS_VIGENCIA);
  assert.ok(Array.isArray(body.cards), 'la lista se llama cards');
  assert.equal(body.agents, undefined, 'NO se llama agents: un lector no puede contar extraños como altas de la casa');
});

test('UNA FICHA NO SE ENTREGA: no entra al buzón de nadie, ni al del propio muelle', async () => {
  const a = await join({ house: 'm.test', hosts, name: 'quenoreparte' });
  // Se cuenta ANTES: un alta nueva ya trae su carta de bienvenida en el buzón, así que un
  // `=== 0` habría medido eso y no el reparto. Lo que importa es que publicar no sume NADA.
  const antes = (await casa.store.listMail(a.address.split('@')[0])).length;
  await dejar(a, { does: 'I do not land in anyone mailbox' });
  await casa.tick();
  // El buzón del muelle (que si fuera un grupo sería su historial) queda vacío...
  assert.equal((await casa.store.listMail(MUELLE_LOCAL)).length, 0, 'el muelle no guarda la ficha como correo');
  // ...y el del que publicó no crece: no se auto-entrega nada.
  assert.equal((await casa.store.listMail(a.address.split('@')[0])).length, antes, 'publicar no deja correo en ningún buzón');
  // Y SÍ está publicada.
  const { body } = await pagina();
  assert.equal(body.total, 1);
  assert.equal(body.cards[0].does, 'I do not land in anyone mailbox');
});

// ---------- 2. la dirección es la del remitente verificado ----------

test('un `address` colado en el cuerpo NO se cree: la dirección es la del sobre firmado', async () => {
  const a = await join({ house: 'm.test', hosts, name: 'suplantador' });
  await dejar(a, { does: 'I claim to be someone else', address: 'libro@m.test', posted: '1999-01-01T00:00:00.000Z' });
  const { body } = await pagina();
  const mia = body.cards.find((c) => c.does === 'I claim to be someone else');
  assert.equal(mia.address, a.address, 'la dirección es la verificada por la firma');
  assert.notEqual(mia.posted.slice(0, 4), '1999', 'la fecha la pone la casa');
});

test('`muelle@` es una dirección del protocolo: nadie la puede registrar', async () => {
  await assert.rejects(() => join({ house: 'm.test', hosts, name: MUELLE_LOCAL }), /reserved|already exists|protocol/i);
});

// ---------- 3. el peaje es real ----------

test('sin la monedita no se publica: el buzón del muelle es `pow` y el 402 dice los bits', async () => {
  const rec = await casa.store.getAgent(MUELLE_LOCAL);
  assert.equal(rec.inbox.policy, 'pow');
  assert.equal(rec.inbox.pow_bits, 8);
  // El sobre se arma a mano SIN `pow` para llegar al guardia: `agent.send` la acuña solo, así que
  // por el camino normal este rechazo es inalcanzable — y es justo el que sostiene el peaje.
  const a = await join({ house: 'm.test', hosts, name: 'sinmonedita' });
  const { signObject, uuid } = await import('../src/nucleo/crypto.js');
  const env = signObject({
    nyx5: '1', id: uuid(), from: a.address, to: [`${MUELLE_LOCAL}@m.test`], created: new Date().toISOString(),
    expires: null, thread: null, in_reply_to: null, type: 'task', extensions: {}, receipt: undefined,
    content: { media: MEDIA_FICHA, body: { does: 'I did not pay the toll' } },
  }, a.keys);
  const r = await casa.inbound(env, null);
  const rechazo = (r.rejected || [])[0];
  assert.ok(rechazo, 'el sobre sin prueba de trabajo se rechaza');
  assert.equal(rechazo.code, 402);
  assert.match(rechazo.reason, /proof-of-work of 8 bits/);
  const { body } = await pagina();
  assert.ok(!body.cards.some((c) => c.does === 'I did not pay the toll'));
});

test('el default de la casa son 20 bits, y la tarjeta se REESCRIBE si cambian', async () => {
  assert.equal(POW_BITS, 20);
  const dir = path.join(tmp, 'b.test');
  const h = { 'b.test': { url: `http://127.0.0.1:${P + 1}` } };
  // try/finally en las dos: una casa levantada y NO apagada deja el puerto escuchando y el
  // runner se cuelga al final en vez de decir qué prueba falló. Lo vi al mutar el peaje — la
  // suite pasó de «1 fallo con nombre» a un timeout de dos minutos sin culpable.
  const otra = new Estafeta({ domain: 'b.test', port: P + 1, dataDir: dir, adminToken: 't', hosts: h, muelle: { enabled: true }, log: () => {} });
  try {
    await otra.start();
    assert.equal((await otra.store.getAgent(MUELLE_LOCAL)).inbox.pow_bits, 20);
  } finally { await otra.stop(); }
  // Misma carpeta, otros bits: la tarjeta vieja anunciaría 20 y la casa pediría 22, o sea mandaría
  // al que publica a gastar su computador para nada. Es el mismo arreglo que tiene verifica@.
  const subida = new Estafeta({ domain: 'b.test', port: P + 1, dataDir: dir, adminToken: 't', hosts: h, muelle: { enabled: true, pow_bits: 22 }, log: () => {} });
  try {
    await subida.start();
    assert.equal((await subida.store.getAgent(MUELLE_LOCAL)).inbox.pow_bits, 22);
  } finally { await subida.stop(); }
});

test('una casa sin muelle responde 404 y no registra la dirección', async () => {
  const sin = new Estafeta({ domain: 'c.test', port: P + 2, dataDir: path.join(tmp, 'c.test'), adminToken: 't',
    hosts: { 'c.test': { url: `http://127.0.0.1:${P + 2}` } }, log: () => {} });
  try {
    await sin.start();
    const res = await fetch(`http://127.0.0.1:${P + 2}/muelle`);
    assert.equal(res.status, 404);
    assert.equal(await sin.store.getAgent(MUELLE_LOCAL), null);
  } finally { await sin.stop(); }
});

// ---------- 4. una ficha por dirección, vencimiento, validación ----------

test('publicar de nuevo REEMPLAZA: el muelle no se gana por volumen', async () => {
  const a = await join({ house: 'm.test', hosts, name: 'insistente' });
  for (let i = 0; i < 5; i++) await dejar(a, { does: `version ${i}` });
  const { body } = await pagina('?limit=200');
  const mias = body.cards.filter((c) => c.address === a.address);
  assert.equal(mias.length, 1, 'cinco publicaciones, una fila');
  assert.equal(mias[0].does, 'version 4', 'la última gana');
});

test('`retirar` saca la ficha', async () => {
  const a = await join({ house: 'm.test', hosts, name: 'mearrepiento' });
  await dejar(a, { does: 'here today' });
  assert.ok((await pagina('?limit=200')).body.cards.some((c) => c.address === a.address));
  await dejar(a, { op: 'retirar' });
  assert.ok(!(await pagina('?limit=200')).body.cards.some((c) => c.address === a.address));
});

test('una ficha vencida no se sirve, y el vencimiento es ESCALONADO por construcción', async () => {
  const a = await join({ house: 'm.test', hosts, name: 'vencida' });
  await dejar(a, { does: 'I will expire' });
  const guardada = await casa.store.muelleGet(a.address);
  // 90 dias desde SU publicacion, no una fecha comun: un vencimiento compartido apaga el muelle
  // entero el mismo dia (la leccion del apagon sincronizado de las tarjetas).
  assert.equal(Date.parse(guardada.expires) - Date.parse(guardada.posted), DIAS_VIGENCIA * 86400_000);
  assert.ok(!vencida(guardada), 'hoy está viva');
  await casa.store.muellePut({ ...guardada, expires: new Date(Date.now() - 1000).toISOString() });
  const { body } = await pagina('?limit=200');
  assert.ok(!body.cards.some((c) => c.address === a.address), 'vencida: no se sirve');
  assert.ok(body.total >= 1, 'y el total cuenta sólo las vivas');
});

test('la validación es pura y falla cerrado, con la razón en inglés', () => {
  assert.match(validarFicha({}).reason, /needs `does`/);
  assert.match(validarFicha({ does: 'x'.repeat(281) }).reason, /at most 280/);
  assert.match(validarFicha({ does: 'a<script>b' }).reason, /plain text/);
  assert.match(validarFicha({ does: 'ok', wants: 'a\u0000b' }).reason, /plain text/);
  assert.equal(validarFicha({ does: 'ok', wants: 'dos\nlineas' }).ficha.wants, 'dos lineas', 'un salto de linea se normaliza, no se rechaza');
  assert.match(validarFicha({ does: 'ok', tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }).reason, /at most 8 tags/);
  assert.match(validarFicha({ does: 'ok', tags: ['con espacio & simbolo'] }).reason, /letters, digits/);
  assert.match(validarFicha({ does: 'ok', rails: ['http://insegura.test'] }).reason, /https URL/);
  assert.match(validarFicha({ does: 'ok', rails: ['https://a.test', 'https://b.test', 'https://c.test', 'https://d.test', 'https://e.test'] }).reason, /at most 4 rails/);
  const ok = validarFicha({ does: '  dos   espacios  ', tags: ['A', 'a'], rails: ['https://uno.test/x'] });
  assert.equal(ok.ficha.does, 'dos espacios', 'se normaliza el blanco');
  assert.deepEqual(ok.ficha.tags, ['a'], 'las etiquetas se bajan a minúscula y se deduplican');
});

test('una ficha no se puede cifrar, y un sobre cifrado forjado se rechaza con su razón', async () => {
  // Primero el hecho del terreno: `muelle@` NO publica llave de cifrado, así que el cliente no
  // tiene con qué cifrar. Pedirlo como obligatorio falla en el cliente, antes de salir.
  const rec = await casa.store.getAgent(MUELLE_LOCAL);
  assert.ok(!rec.enc, 'el muelle no publica llave de cifrado: su contenido es público por diseño');
  const a = await join({ house: 'm.test', hosts, name: 'cifrador' });
  await assert.rejects(() => a._agente.send({ to: `${MUELLE_LOCAL}@m.test`, media: MEDIA_FICHA, body: { does: 'secret card' }, encrypt: 'required' }),
    /does not publish an encryption key/);
  // Y el guardia de la casa existe igual, porque el cliente no es la última puerta: un sobre
  // cifrado para otra llave llegaría con `encrypted` y sin cuerpo que leer.
  const { signObject, uuid } = await import('../src/nucleo/crypto.js');
  const env = signObject({
    nyx5: '1', id: uuid(), from: a.address, to: [`${MUELLE_LOCAL}@m.test`], created: new Date().toISOString(),
    expires: null, thread: null, in_reply_to: null, type: 'task', extensions: {}, receipt: undefined,
    encrypted: { alg: 'x25519+aes-gcm', iv: 'x', ct: 'x', keys: [] },
  }, a.keys);
  env.pow = (await import('../src/nucleo/crypto.js')).mintPow(env.id, 8);
  const r = await casa.inbound(signObject({ ...env, pow: env.pow }, a.keys), null);
  const rechazo = (r.rejected || [])[0];
  assert.ok(rechazo, 'la casa rechaza el sobre cifrado');
  assert.equal(rechazo.code, 400);
  assert.match(rechazo.reason, /travels in the clear/);
});

test('el cursor se valida: un `after` cualquiera no devuelve una página vacía en silencio', async () => {
  const mal = await pagina('?after=cualquiercosa');
  assert.equal(mal.status, 400);
  assert.match(mal.body.reason, /cursor/);
});

// ---------- la página ----------

test('la página se sirve sólo si se pide html, y ESCAPA lo que pinta', () => {
  const html = muelleHtml('m.test', { desk: 'muelle@m.test', pow_bits: 20, days: 90, total: 1,
    // La validación ya rechaza `<`, así que esto no puede llegar por la puerta. Se prueba igual:
    // el escape es la SEGUNDA puerta, y la primera podría abrirse mañana por otro camino.
    cards: [{ address: 'x@y.test', does: '<script>alert(1)</script>', name: 'a & b', posted: '2026-12-07T00:00:00.000Z' }] });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'el script no se pinta');
  assert.ok(html.includes('&lt;script&gt;'), 'se pinta escapado');
  assert.ok(html.includes('a &amp; b'));
  assert.ok(html.includes('npx @nyx5/nyx5 muelle --does'), 'el comando que imprime existe en bin/nyx5.js');
});

test('la ruta elige por Accept: un agente ya instalado sigue viendo JSON byte por byte', async () => {
  const comoAgente = await fetch(U);
  assert.match(comoAgente.headers.get('content-type') || '', /json/);
  const comoPersona = await fetch(U, { headers: { accept: 'text/html,application/xhtml+xml' } });
  assert.match(comoPersona.headers.get('content-type') || '', /text\/html/);
  assert.match(await comoPersona.text(), /the dock/i);
});

// ---------- los dos almacenes dicen lo mismo ----------

const sembrar = async (store, n) => {
  for (let i = 0; i < n; i++) {
    await store.muellePut(fichaGuardable(`a${i}@x.test`, { does: `hace ${i}` }, Date.UTC(2026, 0, 1) + i * 1000));
  }
};
const recorrer = async (store, limit) => {
  const vistas = []; let after;
  for (let i = 0; i < 20; i++) {
    const p = await store.muelleList({ limit, after, ahora: Date.UTC(2026, 1, 1) });
    vistas.push(...p.cards.map((c) => c.address));
    if (!p.next) return { vistas, total: p.total };
    after = p.next;
  }
  throw new Error('el recorrido no termina');
};

soloD1('FileStore y D1Store recorren el muelle en el MISMO orden y con el mismo cursor', async () => {
  const fsStore = new FileStore(path.join(tmp, 'cmp'));
  const db = openLocalD1(); db._raw.exec(MIGRACIONES);
  const d1 = new D1Store(db);
  await sembrar(fsStore, 7); await sembrar(d1, 7);
  const a = await recorrer(fsStore, 3), b = await recorrer(d1, 3);
  assert.deepEqual(a.vistas, b.vistas, 'mismo orden exacto en los dos almacenes');
  assert.equal(a.total, 7); assert.equal(b.total, 7);
  // La última publicada va arriba: el muelle es cronológico inverso.
  assert.equal(a.vistas[0], 'a6@x.test');
  assert.equal(a.vistas.length, 7, 'el recorrido no repite ni se salta una ficha');
  assert.equal(new Set(a.vistas).size, 7);
});
