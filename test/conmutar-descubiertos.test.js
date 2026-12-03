// Las tres reglas duras de la pasada de conmutación. Lo que se prueba acá no es «manda bien»: es
// que NO le hable dos veces a un tercero, que el tope del día la PARE en vez de buscarle la vuelta,
// y que el texto sea el aprobado y nada más.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEXTO, pendientesDe, esTopeDelDia, esTopeDeCortesia, anotar, conmutar,
  RESULTADOS, lineaDeResumen,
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

// EL DEFECTO REAL, 3-dic-2026: la pasada mando 50 mensajes, el log mostro nueve `conmutado` y el
// resumen imprimio `conmutados=0`. Contaba en una clave y leia otra. La prueba no va contra un
// ejemplo inventado: va contra el invariante que ese cero rompio — el resumen tiene que SUMAR lo
// mismo que se anoto en el estado, y sus claves tienen que ser las que devuelve `anotar()`.
test('el resumen cuenta lo MISMO que quedo anotado, clave por clave', async () => {
  const estado = { dominios: {} };
  const guion = { 'a.dev': { ok: true, class: 'message' }, 'b.dev': { ok: true, class: 'task' },
    'c.dev': { ok: true, class: 'error' }, 'd.dev': { ok: false, code: 502, reason: 'x' } };
  const r = await conmutar({
    dominios: Object.keys(guion), estado, dormir: sinDormir,
    enviar: async (dom) => guion[dom],
  });
  const delEstado = {};
  for (const v of Object.values(estado.dominios)) delEstado[v.estado] = (delEstado[v.estado] || 0) + 1;
  assert.deepEqual(delEstado, { conmutado: 2, 'error-del-otro': 1, 'no-salio': 1 });
  for (const [k, n] of Object.entries(delEstado)) {
    assert.equal(r[k], n, `el resumen dice ${r[k]} y el estado dice ${n} para "${k}"`);
  }
  // Y ninguna clave del resumen puede quedar en cero porque nadie la escribe nunca: eso es
  // exactamente lo que paso.
  for (const k of ['conmutado', 'error-del-otro', 'no-salio']) {
    assert.ok(Object.hasOwn(r, k), `falta la clave ${k}`);
  }
});

test('las claves del resumen son LAS MISMAS que devuelve anotar(), letra por letra', () => {
  const posibles = new Set([
    anotar({ ok: true, class: 'message' }).estado,
    anotar({ ok: true, class: 'error' }).estado,
    anotar({ ok: false, code: 1, reason: 'x' }).estado,
  ]);
  assert.deepEqual([...posibles].sort(), ['conmutado', 'error-del-otro', 'no-salio']);
});

// EL DEFECTO REAL, 3-dic-2026: la pasada mando 50 mensajes, el log mostro nueve `conmutado` y la
// linea del resumen imprimio `conmutados=0`. El contador estaba bien; lo que estaba mal era la
// LINEA, que nombraba la clave a mano dentro de una plantilla. Esta prueba va contra esa linea con
// un resumen que sale de `conmutar()`, no inventado: si una clave vuelve a escribirse a mano y deja
// de casar, aca se ve.
test('la linea del resumen dice lo MISMO que quedo anotado (el cero del 3-dic)', async () => {
  const estado = { dominios: {} };
  const guion = { 'a.dev': { ok: true, class: 'message' }, 'b.dev': { ok: true, class: 'task' },
    'c.dev': { ok: true, class: 'error' }, 'd.dev': { ok: false, code: 502, reason: 'x' } };
  const r = await conmutar({ dominios: Object.keys(guion), estado, dormir: sinDormir, enviar: async (d) => guion[d] });

  const delEstado = {};
  for (const v of Object.values(estado.dominios)) delEstado[v.estado] = (delEstado[v.estado] || 0) + 1;
  assert.deepEqual(delEstado, { conmutado: 2, 'error-del-otro': 1, 'no-salio': 1 });

  const linea = lineaDeResumen(r);
  assert.match(linea, /conmutado=2/, `la linea dijo: ${linea}`);
  assert.match(linea, /error-del-otro=1/);
  assert.match(linea, /no-salio=1/);
  // Lo que fallo en produccion: una cifra distinta de cero contada y un cero impreso.
  for (const [k, n] of Object.entries(delEstado)) {
    assert.match(linea, new RegExp(`${k.replace(/-/g, '\\-')}=${n}(\\b|$)`), `${k} deberia decir ${n}: ${linea}`);
  }
});

test('la linea se arma desde RESULTADOS, y RESULTADOS son los estados de anotar()', () => {
  const posibles = new Set([
    anotar({ ok: true, class: 'message' }).estado,
    anotar({ ok: true, class: 'error' }).estado,
    anotar({ ok: false, code: 1, reason: 'x' }).estado,
  ]);
  assert.deepEqual([...posibles].sort(), [...RESULTADOS].sort(),
    'si anotar() gana un estado nuevo y RESULTADOS no, el resumen lo esconde');
  for (const k of RESULTADOS) assert.match(lineaDeResumen({}), new RegExp(`${k.replace(/-/g, '\\-')}=0`));
});

test('los saltados solo aparecen cuando hubo alguno', () => {
  assert.equal(/saltados/.test(lineaDeResumen({ conmutado: 1 })), false);
  assert.match(lineaDeResumen({ conmutado: 1, saltados: 3 }), /saltados=3/);
});
