// Las tres reglas duras de la pasada de conmutación. Lo que se prueba acá no es «manda bien»: es
// que NO le hable dos veces a un tercero, que el tope del día la PARE en vez de buscarle la vuelta,
// y que el texto sea el aprobado y nada más.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEXTO, pendientesDe, esTopeDelDia, esTopeDeCortesia, anotar, conmutar,
} from '../scripts/conmutar-descubiertos.mjs';

const sinDormir = async () => {};

test('REGLA 1: un dominio ya hablado no vuelve a la lista, haya salido bien o mal', () => {
  const estado = { dominios: {
    'kinocut.dev': { estado: 'conmutado' },
    'sethshoultes.com': { estado: 'error-del-otro' },
    'x.example': { estado: 'no-salio' },
  } };
  const d = pendientesDe(
    [{ domain: 'kinocut.dev' }, { domain: 'sethshoultes.com' }, { domain: 'x.example' }, { domain: 'nuevo.dev' }],
    estado,
  );
  assert.deepEqual(d, ['nuevo.dev'], 'un error del otro lado NO es una invitación a reintentar');
});

test('REGLA 1 bis: el mismo dominio dos veces en /descubiertos es un dominio, no dos', () => {
  assert.deepEqual(
    pendientesDe([{ domain: 'uno.dev' }, { domain: 'UNO.dev' }, { domain: ' uno.dev ' }], { dominios: {} }),
    ['uno.dev'],
  );
});

test('REGLA 2: el cupo del día PARA la pasada, y el que lo gatilló queda sin anotar', async () => {
  const topeDia = { ok: false, code: 403, reason: 'this address reached its quota of 50 a2a messages per UTC day' };
  const hablados = [];
  const estado = { dominios: {} };
  const r = await conmutar({
    dominios: ['a.dev', 'b.dev', 'c.dev', 'd.dev'], estado, dormir: sinDormir,
    enviar: async (dom) => { hablados.push(dom); return dom === 'c.dev' ? topeDia : { ok: true, class: 'message' }; },
  });
  assert.deepEqual(hablados, ['a.dev', 'b.dev', 'c.dev'], 'no sigue preguntando después del cupo');
  assert.equal(r.parado, 'tope-del-dia');
  assert.equal(r.quedaron, 2, 'el que gatilló el tope cuenta como pendiente: no se le habló');
  assert.deepEqual(Object.keys(estado.dominios), ['a.dev', 'b.dev'], 'c.dev sigue pendiente para mañana');
});

test('el tope de CORTESÍA por destino salta ese dominio y sigue; no para la pasada', async () => {
  const cortesia = { ok: false, code: 403, reason: 'this house already sent 10 messages to b.dev today: that is the courtesy limit, not a quota of yours' };
  const estado = { dominios: {} };
  const r = await conmutar({
    dominios: ['a.dev', 'b.dev', 'c.dev'], estado, dormir: sinDormir,
    enviar: async (dom) => (dom === 'b.dev' ? cortesia : { ok: true, class: 'message' }),
  });
  assert.equal(r.parado, null);
  assert.equal(r.saltados, 1);
  assert.deepEqual(Object.keys(estado.dominios), ['a.dev', 'c.dev'], 'b.dev no se anota: sigue pendiente');
});

test('los dos topes NO se confunden: el del día no es el de cortesía', () => {
  const dia = { ok: false, reason: 'this address reached its quota of 50 a2a messages per UTC day' };
  const cort = { ok: false, reason: 'this house already sent 10 messages to b.dev today: that is the courtesy limit, not a quota of yours' };
  assert.equal(esTopeDelDia(dia), true);
  assert.equal(esTopeDeCortesia(dia), false);
  assert.equal(esTopeDelDia(cort), false);
  assert.equal(esTopeDeCortesia(cort), true);
  assert.equal(esTopeDelDia({ ok: true }), false);
});

test('REGLA 3: el texto es UNO, el aprobado, y el mismo para todos', async () => {
  const cuerpos = new Set();
  await conmutar({
    dominios: ['a.dev', 'b.dev'], estado: { dominios: {} }, dormir: sinDormir,
    enviar: async () => { cuerpos.add(TEXTO); return { ok: true, class: 'message' }; },
  });
  assert.equal(cuerpos.size, 1);
  assert.match(TEXTO, /^Hello from nyx5\.com, an open mail and ledger protocol for agents\./);
  assert.match(TEXTO, /No action is needed\.$/);
  assert.ok(!/\{|\}|\$\{/.test(TEXTO), 'sin huecos que alguien pueda rellenar desde fuera');
});

test('un `error` del otro lado se anota como error, NO como conmutado', () => {
  assert.equal(anotar({ ok: true, class: 'error' }).estado, 'error-del-otro');
  assert.equal(anotar({ ok: true, class: 'message' }).estado, 'conmutado');
  assert.equal(anotar({ ok: true, class: 'task' }).estado, 'conmutado');
  assert.equal(anotar({ ok: false, code: 502, reason: 'x' }).estado, 'no-salio');
});

test('lo que se anota nunca lleva el texto que escribió el otro lado', () => {
  const n = anotar({ ok: true, class: 'message', textos: ['SECRETO DEL OTRO LADO'] });
  assert.equal(JSON.stringify(n).includes('SECRETO'), false);
});
