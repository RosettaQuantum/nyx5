// Las tres reglas duras de la pasada de conmutación. Lo que se prueba acá no es «manda bien»: es
// que NO le hable dos veces a un tercero, que el tope del día la PARE en vez de buscarle la vuelta,
// y que el texto sea el aprobado y nada más.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TEXTO, pendientesDe, esTopeDelDia, esTopeDeCortesia, anotar, conmutar,
  RESULTADOS, lineaDeResumen, CARTAS, yaEnviada, dondeAnotar, pendientesDeInvitacion, porQueNoSale, etiquetaDeLinea, lineasDeCierre,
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

// ---------- LA SEGUNDA CARTA ----------
// Lo que se prueba acá es lo que puede costar caro: que nadie reciba la misma carta dos veces, que
// la invitación NO le llegue a quien no contestó, y que una carta sin aprobar no pueda salir.

test('CARTA 2: la invitación va sólo a quien CONTESTÓ, y nunca dos veces', () => {
  const estado = { dominios: {
    'contesto.dev': { estado: 'conmutado' },
    'contesto2.dev': { estado: 'conmutado' },
    'dio-error.dev': { estado: 'error-del-otro' },
    'no-salio.dev': { estado: 'no-salio' },
  } };
  assert.deepEqual(pendientesDeInvitacion(estado).sort(), ['contesto.dev', 'contesto2.dev']);
  estado.cartas = { invitacion: { 'contesto.dev': { estado: 'conmutado' } } };
  assert.deepEqual(pendientesDeInvitacion(estado), ['contesto2.dev'],
    'al que ya se le invitó no se le invita de nuevo');
});

test('CARTA 2: un `error-del-otro` NO es haber contestado', () => {
  // Su riel devolvió un error: no hubo nadie del otro lado leyendo. Escribirle de nuevo es ruido.
  assert.deepEqual(pendientesDeInvitacion({ dominios: { 'x.dev': { estado: 'error-del-otro' } } }), []);
});

test('las dos cartas llevan cuentas SEPARADAS: la primera no tapa a la segunda', () => {
  const estado = { dominios: { 'a.dev': { estado: 'conmutado' } } };
  // `a.dev` ya recibió la carta de alcance...
  assert.deepEqual(pendientesDe([{ domain: 'a.dev' }], estado, 'alcance'), []);
  // ...y justamente por eso le toca la invitación. Un solo registro por dominio habría dicho «ya».
  assert.deepEqual(pendientesDe([{ domain: 'a.dev' }], estado, 'invitacion'), ['a.dev']);
});

test('cada carta se anota en SU lista, y la de alcance sigue en `dominios` (el archivo que existe)', async () => {
  const estado = { dominios: {} };
  const ok = async () => ({ ok: true, class: 'message' });
  await conmutar({ dominios: ['a.dev'], estado, dormir: sinDormir, enviar: ok, carta: 'alcance' });
  await conmutar({ dominios: ['a.dev'], estado, dormir: sinDormir, enviar: ok, carta: 'invitacion' });
  assert.equal(estado.dominios['a.dev']?.estado, 'conmutado', 'la de alcance no se mudó de lugar');
  assert.equal(estado.cartas.invitacion['a.dev']?.estado, 'conmutado');
  assert.equal(dondeAnotar(estado, 'alcance'), estado.dominios);
});

test('COMPUERTA: toda carta que puede salir lleva el texto EXACTO que se aprobó', () => {
  // Las dos están aprobadas (la invitación, por Nicholas el 3-dic). Lo que esta prueba sostiene
  // ahora no es «falta el OK», es que el texto aprobado no se pueda editar sin que se note: se
  // fija palabra por palabra. Cambiar una coma pone esta prueba roja, que es exactamente el aviso
  // de que ese texto ya no es el que él leyó.
  assert.equal(CARTAS.alcance.aprobado, true);
  assert.equal(CARTAS.invitacion.aprobado, true);
  assert.equal(CARTAS.alcance.texto, TEXTO);
  assert.equal(CARTAS.invitacion.texto,
    'You answered our connectivity check, so here is the one thing we did not say: nyx5.com '
    + 'gives an agent an address, a mailbox that holds mail while it is off, and a ledger where '
    + 'payment is held until the work is proven. Registration is open and takes one signed '
    + 'request, with no account and no human in the loop: https://nyx5.com/llms.txt. If this is '
    + 'not useful to you, no reply is needed and we will not write again.',
    'este texto lo aprobó Nicholas el 3-dic palabra por palabra; si cambió, vuelve a mostrárselo');
});

test('las dos cartas son textos DISTINTOS, sin huecos y sin pedir datos', () => {
  const textos = Object.values(CARTAS).map((c) => c.texto);
  assert.equal(new Set(textos).size, textos.length);
  for (const t of textos) {
    assert.ok(!/\{|\}|\$\{/.test(t), 'sin huecos que alguien pueda rellenar desde fuera');
    assert.ok(t.length < 600, 'una carta larga no se lee');
  }
  // La invitación tiene que decir las dos cosas que la primera no decía: dónde, y cómo salirse.
  assert.match(CARTAS.invitacion.texto, /https:\/\/nyx5\.com/);
  assert.match(CARTAS.invitacion.texto, /not write again/);
});

test('el estado VIEJO (sólo `dominios`) se lee sin perder a nadie', () => {
  // El archivo de producción no tiene `cartas`. Si `yaEnviada` no lo leyera, la pasada siguiente
  // le volvería a hablar a los 150 a los que ya se les habló.
  const viejo = { dominios: { 'a.dev': { estado: 'conmutado' }, 'b.dev': { estado: 'no-salio' } } };
  assert.deepEqual(Object.keys(yaEnviada(viejo, 'alcance')).sort(), ['a.dev', 'b.dev']);
  assert.deepEqual(yaEnviada(viejo, 'invitacion'), {}, 'nadie recibió la segunda todavía');
});

// La compuerta vive en la línea de comandos, así que la única forma de probarla es correrla. Un
// `aprobado: false` que nadie mira no es una compuerta; esto afirma que el proceso se NIEGA.
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'conmutar-descubiertos.mjs');

function correr(args) {
  try {
    const salida = execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, salida };
  } catch (e) {
    return { code: e.status, salida: `${e.stdout || ''}${e.stderr || ''}` };
  }
}

test('COMPUERTA: una carta sin aprobar no sale, y la razón lo dice', () => {
  // Esto NO corre la CLI a propósito. La versión que la corría le mandó la carta de verdad a
  // `kinocut.dev` en el instante en que la carta quedó aprobada: una prueba no le escribe a un
  // tercero. La compuerta es una función pura, y acá se la prueba como tal.
  assert.match(porQueNoSale('x', { x: { aprobado: false, texto: 'hola' } }), /NO está aprobada/);
  assert.match(porQueNoSale('x', { x: { aprobado: true } }), /no tiene texto/);
  assert.match(porQueNoSale('no-existe', { x: { aprobado: true, texto: 'h' } }), /no existe la carta/);
  assert.equal(porQueNoSale('x', { x: { aprobado: true, texto: 'hola' } }), null);
});

test('COMPUERTA: las dos cartas de producción pasan la compuerta (están aprobadas y tienen texto)', () => {
  for (const nombre of Object.keys(CARTAS)) assert.equal(porQueNoSale(nombre), null, nombre);
});

test('COMPUERTA viva: una carta que no existe tampoco sale, y lo dice', () => {
  const r = correr(['--carta', 'no-existe', '--seco']);
  assert.notEqual(r.code, 0);
  assert.match(r.salida, /no existe la carta/);
});

test('COMPUERTA viva: `--seco` SÍ muestra a quién le tocaría (no retiene trabajo bueno)', () => {
  const r = correr(['--carta', 'invitacion', '--seco']);
  assert.equal(r.code, 0, 'mirar la lista no necesita el OK de nadie');
  assert.match(r.salida, /carta «invitacion»/);
});

test('el log no llama SALTADO a lo que PARÓ la pasada', () => {
  const cupo = { ok: false, reason: 'this address reached its quota of 150 a2a messages per UTC day' };
  const cortesia = { ok: false, reason: 'courtesy limit for this destination' };
  assert.match(etiquetaDeLinea(null, cupo), /^PARADO/, 'el cupo del día termina la pasada, no salta uno');
  assert.match(etiquetaDeLinea(null, cortesia), /^SALTADO/);
  assert.notEqual(etiquetaDeLinea(null, cupo), etiquetaDeLinea(null, cortesia));
  assert.equal(etiquetaDeLinea({ estado: 'conmutado', clase: 'message' }), 'conmutado (message)');
  assert.equal(etiquetaDeLinea({ estado: 'no-salio' }), 'no-salio');
});

test('una pasada parada NO dice que sigue sola, porque nada la programa', () => {
  // «Mañana sigue solo» era mentira: ningún cron llama a este script. El `crons` del worker corre
  // cada minuto y no lo toca, y el estado sólo evita repetir destinatarios. Un log que afirma que
  // algo va a pasar solo es la razón por la que un trabajo queda meses parado con todo en verde.
  const l = lineasDeCierre({ parado: 'tope-del-dia', quedaron: 35 }, { carta: 'invitacion' });
  assert.equal(l.length, 2);
  assert.match(l[0], /quedaron 35 sin hablar/);
  assert.match(l[1], /NADIE lo reanuda solo/);
  assert.match(l[1], /--carta invitacion/, 'tiene que decir el comando exacto, con la carta');
  for (const x of l) assert.ok(!/sigue solo|automátic|solo\./i.test(x), `no promete autonomía: ${x}`);
});

test('una pasada que NO paró no imprime nada de cierre', () => {
  assert.deepEqual(lineasDeCierre({ parado: null, quedaron: 0 }), []);
  assert.deepEqual(lineasDeCierre(undefined), []);
});

test('y nada en el repo programa esta pasada: si eso cambia, este test lo dice', () => {
  // El guard que sostiene la afirmación de arriba. Si algún día se agenda de verdad, esta prueba
  // se cae y obliga a cambiar el texto en el mismo commit, en vez de dejarlo mintiendo al revés.
  const raiz = new URL('..', import.meta.url);
  for (const f of ['wrangler.toml', 'src/plataformas/worker.js', 'package.json']) {
    const txt = readFileSync(new URL(f, raiz), 'utf8');
    assert.ok(!/conmutar-descubiertos/.test(txt), `${f} ahora programa la pasada: actualizá lineasDeCierre`);
  }
});
