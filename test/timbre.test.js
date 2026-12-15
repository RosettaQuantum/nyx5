// node --test test/
// EL TIMBRE: la punta de este lado del cable. Lo que se prueba no es que "suene": es que NO suene
// cuando no debe, porque cada timbrazo lanza un modelo y eso es plata del dueño.
//
//  1. Una firma falsa no suena. Una firma buena de OTRA casa tampoco. Una llave que la casa no
//     publica tampoco (creerle a la `kid` de la cabecera sería dejar que el que toca traiga su
//     propia llave).
//  2. El mismo sobre no se paga dos veces, y un día no puede costar más que el cupo.
//  3. Un timbrazo FALSO no gasta cupo ni ensucia la lista de vistos: si lo hiciera, cualquiera
//     silencia los timbrazos buenos desde afuera, gratis.
//  4. Y el grito: una casa de verdad entregando un sobre de verdad toca el timbre DENTRO de la
//     entrega, sin que nadie pregunte nada, y el sobre sigue sin leer en el buzón — el aviso es un
//     timbre, no una entrega.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Estafeta } from '../src/correo/estafeta.js';
import { Resolver } from '../src/correo/resolver.js';
import { join } from '../src/correo/unirse.js';
import { generateKeys, signBytes, verifyBytes } from '../src/nucleo/crypto.js';
import {
  CUPO_DIA, parseAviso, verificarAviso, decidir, nuevoEstado, entornoDe, atender, leerCuerpo,
  cargaDeRegistro, sinAnotaciones, CAMPOS_QUE_SE_CONSERVAN, CAMPOS_DE_LA_CASA, TIPOS_QUE_NO_DESPIERTAN,
} from '../src/correo/timbre.js';

const P = 4911, P2 = 4912;
const hosts = { 'h.test': { url: `http://127.0.0.1:${P}` } };

// Una casa de mentira para las pruebas puras: publica una llave y firma como firma la casa.
const casaFalsa = (llaves) => ({ domainCard: async () => ({ keys: [{ sig: llaves.sig }] }) });
const cabecera = (dom, llaves, id) => `domain=${dom}; kid=${llaves.sig}; sig=${signBytes(`push:${id}`, llaves)}`;

// ---------- 1. quién puede tocar ----------

test('una cabecera a medias no es un aviso', () => {
  assert.equal(parseAviso(undefined), null);
  assert.equal(parseAviso('domain=h.test; kid=abc'), null, 'sin sig no es aviso');
  assert.equal(parseAviso('kid=abc; sig=xyz'), null, 'sin domain no es aviso');
  assert.deepEqual(parseAviso('domain=H.Test; kid=abc; sig=xyz'), { domain: 'h.test', kid: 'abc', sig: 'xyz' });
});

test('UNA FIRMA FALSA NO SUENA', async () => {
  const k = generateKeys();
  const r = await verificarAviso({
    header: `domain=h.test; kid=${k.sig}; sig=${signBytes('push:OTRO-ID', k)}`,
    cuerpo: { envelope: { id: 'ESTE-ID' } }, casa: 'h.test', resolver: casaFalsa(k), verificar: verifyBytes,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 401);
  assert.match(r.reason, /signature does not cover this envelope id/);
});

test('una firma BUENA de otra casa es la firma buena de un desconocido', async () => {
  const k = generateKeys();
  const r = await verificarAviso({
    header: cabecera('otra.test', k, 'ID-1'), cuerpo: { envelope: { id: 'ID-1' } },
    casa: 'h.test', resolver: casaFalsa(k), verificar: verifyBytes,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 403);
  assert.match(r.reason, /only answers to h\.test/);
});

test('la kid de la cabecera NO es autoridad: tiene que estar entre las que publica la casa', async () => {
  const dela = generateKeys(), suya = generateKeys();
  // Firma perfecta... con una llave que la casa no publica. El que toca trajo la suya.
  const r = await verificarAviso({
    header: cabecera('h.test', suya, 'ID-2'), cuerpo: { envelope: { id: 'ID-2' } },
    casa: 'h.test', resolver: casaFalsa(dela), verificar: verifyBytes,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 403);
  assert.match(r.reason, /does not belong to h\.test/);
});

test('una firma buena de la casa, sobre este sobre, SÍ suena', async () => {
  const k = generateKeys();
  const r = await verificarAviso({
    header: cabecera('h.test', k, 'ID-3'), cuerpo: { envelope: { id: 'ID-3' } },
    casa: 'h.test', resolver: casaFalsa(k), verificar: verifyBytes,
  });
  assert.deepEqual(r, { ok: true, id: 'ID-3' });
});

// ---------- 2. la plata ----------

test('el mismo sobre no se paga dos veces', () => {
  const e = nuevoEstado();
  assert.equal(decidir(e, 'X').correr, true);
  const otra = decidir(e, 'X');
  assert.equal(otra.correr, false);
  assert.match(otra.reason, /already rung/);
  assert.equal(e.lanzados, 1, 'el segundo no gasta cupo');
});

test('el cupo del día es un techo y se dice con su número', () => {
  const e = nuevoEstado();
  for (let i = 0; i < 3; i++) assert.equal(decidir(e, `id-${i}`, { cupo: 3 }).correr, true);
  const r = decidir(e, 'id-4', { cupo: 3 });
  assert.equal(r.correr, false);
  assert.equal(r.code, 429);
  assert.match(r.reason, /daily cap of 3/);
});

test('el cupo se reinicia con el día UTC', () => {
  const ayer = Date.parse('2026-12-14T23:59:00Z'), hoy = Date.parse('2026-12-15T00:01:00Z');
  const e = nuevoEstado(ayer);
  decidir(e, 'a', { cupo: 1, ahora: ayer });
  assert.equal(decidir(e, 'b', { cupo: 1, ahora: ayer }).correr, false);
  assert.equal(decidir(e, 'c', { cupo: 1, ahora: hoy }).correr, true, 'otro día, otro cupo');
});

test('el entorno lleva lo justo para ir a mirar: ni asunto ni cuerpo', () => {
  const env = entornoDe({ id: 'i', from: 'a@h.test', subject: 'texto ajeno', body: { secreto: 1 } }, { casa: 'h.test', direccion: 'b@h.test' });
  assert.deepEqual(Object.keys(env).sort(), ['NYX5_ENVELOPE_ID', 'NYX5_FROM', 'NYX5_HOUSE', 'NYX5_PUSH', 'NYX5_RAIL', 'NYX5_TO']);
  assert.equal(JSON.stringify(env).includes('texto ajeno'), false);
  assert.equal(JSON.stringify(env).includes('secreto'), false);
});

// ---------- 3. un timbrazo falso no deja huella ----------

test('UN TIMBRAZO FALSO NO GASTA CUPO NI ENSUCIA LOS VISTOS', async () => {
  const k = generateKeys(), estado = nuevoEstado();
  let corridas = 0;
  const req = { method: 'POST', headers: { 'x-nyx5-push': `domain=h.test; kid=${k.sig}; sig=firma-inventada` } };
  const r = await atender({
    req, cuerpoTexto: JSON.stringify({ envelope: { id: 'ID-FALSO' } }), casa: 'h.test', direccion: 'b@h.test',
    resolver: casaFalsa(k), verificar: verifyBytes, estado, correr: () => { corridas++; return { code: 0 }; },
  });
  assert.equal(r.status, 401);
  assert.equal(corridas, 0, 'no corrió nada');
  assert.equal(estado.lanzados, 0, 'no gastó cupo');
  assert.deepEqual(estado.vistos, [], 'y NO dejó el id en vistos: si lo dejara, cualquiera silencia el timbrazo bueno de ese sobre');
});

test('un cuerpo que no es JSON, y un GET, no llegan ni a la firma', async () => {
  const k = generateKeys();
  const a = await atender({ req: { method: 'POST', headers: {} }, cuerpoTexto: 'no soy json', casa: 'h.test', resolver: casaFalsa(k), verificar: verifyBytes, estado: nuevoEstado() });
  assert.equal(a.status, 400);
  const b = await atender({ req: { method: 'GET', headers: {} }, cuerpoTexto: '{}', casa: 'h.test', resolver: casaFalsa(k), verificar: verifyBytes, estado: nuevoEstado() });
  assert.equal(b.status, 405);
});

// ---------- 4. el grito: el cable entero, con una casa de verdad ----------

test('UNA CASA DE VERDAD TOCA EL TIMBRE AL ENTREGAR, Y NADIE PREGUNTÓ NADA', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-timbre-'));
  const casa = new Estafeta({
    domain: 'h.test', port: P, dataDir: path.join(tmp, 'h.test'), adminToken: 't', hosts,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 200 }, log: () => {},
  });
  await casa.start();

  const estado = nuevoEstado();
  const corridas = [];
  const resolver = new Resolver({ hosts });
  const receptor = http.createServer(async (req, res) => {
    const texto = await leerCuerpo(req).catch(() => '');
    const r = await atender({
      req, cuerpoTexto: texto, casa: 'h.test', direccion: `b@h.test`, resolver, verificar: verifyBytes, estado,
      correr: ({ entorno, entrada }) => { corridas.push({ entorno, entrada }); return { code: 0 }; },
    });
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.body));
  });
  await new Promise((s) => receptor.listen(P2, '127.0.0.1', s));

  try {
    const quien = await join({ house: 'h.test', hosts, name: 'dueno' });
    const b = await join({ house: 'h.test', hosts, name: 'durmiente' });
    // La tarjeta se re-certifica con el webhook, conservando lo que ya tenía.
    await b._agente.register({ webhook: `http://127.0.0.1:${P2}/timbre`, capabilities: b.card.capabilities, inbox: b.card.inbox });

    await quien._agente.send({ to: b.address, subject: 'enciende la ampolleta', body: { prueba: 1 }, encrypt: false });
    await casa.tick();
    // La casa espera sus propios avisos en el ciclo (`flushPushes`); un respiro corto por si el
    // POST está en vuelo. No es un poll: no se le pregunta nada a la casa.
    for (let i = 0; i < 40 && corridas.length === 0; i++) await new Promise((s) => setTimeout(s, 25));

    assert.equal(corridas.length, 1, 'sonó una vez, al entregar');
    assert.equal(corridas[0].entorno.NYX5_FROM, quien.address);
    assert.equal(corridas[0].entorno.NYX5_TO, 'b@h.test');
    assert.ok(corridas[0].entrada.includes('"id"'), 'el sobre va por la ENTRADA, nunca por argv');

    // El aviso es un TIMBRE, no una entrega: el sobre sigue sin leer en el buzón, que es la cola.
    const buzon = await casa.store.listMail('durmiente');
    assert.ok(buzon.some((m) => m.envelope?.from === quien.address), 'el sobre está en el buzón, SIN LEER: el aviso no lo consume');

    // Y un timbrazo falso contra el MISMO receptor, por el socket de verdad, no corre nada.
    const antes = corridas.length;
    const res = await fetch(`http://127.0.0.1:${P2}/timbre`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyx5-push': `domain=h.test; kid=${generateKeys().sig}; sig=cualquiera` },
      body: JSON.stringify({ envelope: { id: 'INVENTADO', from: 'malo@otra.test' } }),
    });
    assert.equal(res.status, 403, 'una llave que la casa no publica no entra');
    assert.equal(corridas.length, antes, 'y no corrió nada');
  } finally {
    await new Promise((s) => receptor.close(s));
    await casa.stop();
  }
});

// ---------- 5. el bucle del acuse (medido en produccion el 15-dic-2026) ----------

test('UN ACUSE NO DESPIERTA A NADIE: es el bucle que se midio en produccion', async () => {
  // El 15-dic, a tres minutos de encender el cable: 9 timbrazos, 6 de postmaster@. El trabajo
  // contestaba, la casa acusaba la respuesta, el acuse tocaba el timbre, y asi. Esto es ese bucle.
  const k = generateKeys(), estado = nuevoEstado();
  let corridas = 0;
  const acuse = { envelope: { id: 'ACUSE-1', from: 'postmaster@h.test', type: 'receipt' } };
  const r = await atender({
    req: { method: 'POST', headers: { 'x-nyx5-push': cabecera('h.test', k, 'ACUSE-1') } },
    cuerpoTexto: JSON.stringify(acuse), casa: 'h.test', direccion: 'b@h.test',
    resolver: casaFalsa(k), verificar: verifyBytes, estado, correr: () => { corridas++; return { code: 0 }; },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.ran, false);
  assert.match(r.body.reason, /receipt is not work/);
  assert.equal(corridas, 0, 'no desperto a nadie');
  assert.equal(estado.lanzados, 0, 'y NO gasto cupo: un bucle que gasta sigue costando aunque no corra nada');
});

test('un sobre normal con la misma firma SI despierta: la guardia es del tipo, no del remitente', async () => {
  const k = generateKeys(), estado = nuevoEstado();
  let corridas = 0;
  const r = await atender({
    req: { method: 'POST', headers: { 'x-nyx5-push': cabecera('h.test', k, 'TRABAJO-1') } },
    cuerpoTexto: JSON.stringify({ envelope: { id: 'TRABAJO-1', from: 'a@h.test', type: 'message' } }),
    casa: 'h.test', direccion: 'b@h.test', resolver: casaFalsa(k), verificar: verifyBytes, estado,
    correr: () => { corridas++; return { code: 0 }; },
  });
  assert.equal(r.status, 202);
  assert.equal(corridas, 1);
  assert.deepEqual(TIPOS_QUE_NO_DESPIERTAN, ['receipt']);
});

// ---------- 6. re-certificar sin perder nada (defecto real del 15-dic-2026) ----------

// La forma EXACTA de una tarjeta de produccion: la de `code.nicholas@nyx5.com`, que es la que se
// rompio. Direcciones de ejemplo, campos y anidamiento identicos.
const TARJETA_REAL = Object.freeze({
  nyx5: '1', address: 'code.alguien@h.test',
  sig: 'LLAVE-SIG', enc: 'LLAVE-ENC',
  capabilities: { accepts: ['text/plain', 'application/json'] },
  inbox: { policy: 'allowlist', allowlist: ['alguien@h.test', 'otro@h.test'] },
  delegation: { by: 'alguien@h.test', address: 'code.alguien@h.test', sig: 'LLAVE-SIG', scope: {}, valid_until: '2027-03-02T18:31:54.034Z', signature: { alg: 'Ed25519', kid: 'K', value: 'V' } },
  valid_from: '2026-12-02T18:31:57.565Z', valid_until: '2027-03-02T18:31:54.034Z',
  previous: [], certification: { alg: 'Ed25519', kid: 'K', value: 'V' },
});

test('FIJAR EL TIMBRE NO PUEDE BORRAR EL VENCIMIENTO NI LAS CAPACIDADES', () => {
  // Esto paso de verdad: re-certificar pasando solo capacidades y buzon dejo `valid_until: null`
  // —una tarjeta sin vencimiento, el defecto del apagon sincronizado— y borro la delegacion.
  const { carga, perdido } = cargaDeRegistro(TARJETA_REAL, { webhook: 'https://cable/timbre' });
  assert.equal(carga.valid_until, TARJETA_REAL.valid_until, 'el vencimiento viaja');
  assert.deepEqual(carga.capabilities, TARJETA_REAL.capabilities);
  assert.deepEqual(carga.inbox, TARJETA_REAL.inbox, 'los 2 de la allowlist siguen ahi');
  assert.equal(carga.webhook, 'https://cable/timbre');
  assert.deepEqual(carga.delegation, TARJETA_REAL.delegation, 'y la delegacion TAMBIEN viaja: sin ella la tarjeta deja de ser de un subagente');
  assert.deepEqual(perdido, [], 'nada se queda afuera');
});

test('LAS ANOTACIONES DEL RESOLVER NO VIAJAN DE VUELTA: rompen la firma del documento', () => {
  // Medido el 15-dic-2026 contra produccion: el resolver devuelve la tarjeta con campos propios
  // (`_domain`, `_estafeta`) y la delegacion con `_parent` adentro. Mandarla asi daba
  // «invalid delegation: it must be signed by the parent and match the card», porque con un campo
  // de mas el canonico ya no es el que firmo el padre.
  const anotada = {
    ...TARJETA_REAL, _domain: 'h.test', _estafeta: 'https://h.test',
    delegation: { ...TARJETA_REAL.delegation, _parent: { sig: 'LA-DEL-PADRE' } },
  };
  const { carga } = cargaDeRegistro(anotada, { webhook: 'https://cable/timbre' });
  assert.deepEqual(carga.delegation, TARJETA_REAL.delegation, 'la delegacion viaja LIMPIA');
  assert.equal(JSON.stringify(carga).includes('_parent'), false);
  assert.equal(JSON.stringify(carga).includes('_estafeta'), false);
  // Y la funcion es general: limpia a cualquier profundidad, no solo esos tres nombres.
  assert.deepEqual(sinAnotaciones({ a: 1, _b: 2, c: [{ _d: 3, e: 4 }] }), { a: 1, c: [{ e: 4 }] });
});

test('QUITAR el timbre tampoco borra nada', () => {
  const { carga } = cargaDeRegistro(TARJETA_REAL, { webhook: null });
  assert.equal(carga.webhook, null);
  assert.equal(carga.valid_until, TARJETA_REAL.valid_until);
});

test('un campo nuevo de la tarjeta no se puede perder en silencio', () => {
  // Falla cerrado: el dia que la tarjeta gane un campo, o se conserva, o se declara de la casa, o
  // esta prueba lo nombra. Es la unica forma de que no se pierda firmado y sin decir nada.
  const sinCubrir = cargaDeRegistro(TARJETA_REAL, { webhook: null }).perdido;
  assert.deepEqual(sinCubrir, [], `estos campos de la tarjeta se perderian al fijar el timbre: ${sinCubrir.join(', ')}`);
});

test('sin la tarjeta actual no se re-certifica: hacerlo a ciegas es perderla', () => {
  assert.throws(() => cargaDeRegistro(null, { webhook: 'https://x/t' }), /current card is needed/);
});

test('el cupo por defecto son 50 despertares al día', () => {
  assert.equal(CUPO_DIA, 50);
});
