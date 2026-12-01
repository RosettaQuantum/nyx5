// node --test test/
// LA ÚLTIMA MILLA (1-dic-2026): que un sobre que llegó haga que algo CORRA.
//
// El caso de prueba no es inventado. El 1-dic-2026 nyx5.com tenía 800 sobres sin leer en 116
// buzones y cero agentes con webhook; `claude.nico@` le había escrito a `code.nicholas@` un
// encargo real que llevaba una hora y media en el buzón, firmado y descifrable, sin que nada lo
// recogiera. Cada prueba de acá es una de las formas en que ese reparto se puede romper, y la
// primera —drenar lo pendiente— es la que hace la diferencia entre ver los 800 y no verlos nunca.
//
// Sin casa y sin red: el agente es un doble con `inbox`, `open`, `ack` y `wait`. Lo que se mide es
// la máquina del reparto, no el transporte, que ya tiene sus propias suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { escuchar, drenar, entregarUno, entornoDe, tomarCupo, nuevoEstado, razonParaNoEscuchar, CUPO_DIA, ENV_MAX } from '../src/correo/escucha.js';

const sobre = (id, extra = {}) => ({ received: '2026-12-01T19:03:18.578Z', envelope: { id, from: 'claude.nico@nyx5.com', to: ['code.nicholas@nyx5.com'], type: 'message', content: { media: 'text/plain', body: 'hola' }, ...extra } });

// Un agente de mentira. `abre` y `ackea` se pueden hacer fallar: los dos caminos importan.
function agenteFalso({ pendientes = [], abre = null, ackea = null, espera = [] } = {}) {
  const a = {
    address: 'code.nicholas@nyx5.com', local: 'code.nicholas',
    acked: [], abiertos: 0, esperas: 0,
    async inbox() { return pendientes; },
    async open(env) { a.abiertos++; if (abre) return abre(env); return { ...env, sender: { verified: true } }; },
    async ack(ids) { if (ackea) return ackea(ids); a.acked.push(...ids); return ids.length; },
    async wait() { a.esperas++; return espera.shift() || null; },
    async whoami() { return { address: a.address, custody: null }; },
  };
  return a;
}

// El comando: cuenta llamadas, devuelve el código que se le diga y registra el orden.
function comandoFalso(codigo = 0, bitacora = []) {
  const f = async ({ sobre: s, entorno, entrada }) => {
    bitacora.push({ id: s.id, entorno, entrada, en: 'inicio' });
    await new Promise((r) => setTimeout(r, 1));
    bitacora.push({ id: s.id, en: 'fin' });
    return { code: typeof codigo === 'function' ? codigo(s) : codigo };
  };
  f.bitacora = bitacora;
  return f;
}

test('drena lo PENDIENTE: sin eso, los sobres de ayer no existen para el repartidor', async () => {
  const a = agenteFalso({ pendientes: [sobre('uno'), sobre('dos'), sobre('tres')] });
  const correr = comandoFalso(0);
  const estado = nuevoEstado();
  const hechos = await drenar({ agente: a, correr, estado });
  assert.equal(hechos.length, 3);
  assert.deepEqual(hechos.map((h) => h.estado), ['entregado', 'entregado', 'entregado']);
  assert.deepEqual(a.acked, ['uno', 'dos', 'tres']);
  assert.equal(correr.bitacora.filter((b) => b.en === 'inicio').length, 3);
});

test('el bucle drena ANTES de esperar, y la espera larga no es la que ve lo viejo', async () => {
  const a = agenteFalso({ pendientes: [sobre('viejo')], espera: [sobre('nuevo')] });
  const estado = nuevoEstado();
  const hechos = await escuchar({ agente: a, correr: comandoFalso(0), estado, seguir: true, vueltas: 1, segundos: 1 });
  // El viejo salió del buzón sin que ninguna espera lo trajera, y el nuevo llegó por la espera.
  assert.deepEqual(a.acked, ['viejo', 'nuevo']);
  assert.equal(a.esperas, 1);
  assert.equal(hechos.length, 2);
});

test('sin comando no se confirma NADA: un mirón que ackea vacía el buzón de alguien que no leyó', async () => {
  const a = agenteFalso({ pendientes: [sobre('uno'), sobre('dos')] });
  const estado = nuevoEstado();
  const hechos = await drenar({ agente: a, estado });
  assert.deepEqual(hechos.map((h) => h.estado), ['mirado', 'mirado']);
  assert.deepEqual(a.acked, []);
  assert.deepEqual(estado.entregados, {});
  // Y abrirlos sí: mirar es leer, no sólo contar.
  assert.equal(a.abiertos, 2);
  assert.equal(hechos[0].sobre.content.body, 'hola');
});

test('el acuse va DESPUÉS del comando y sólo con cero: un comando que falla deja el sobre en el buzón', async () => {
  const a = agenteFalso({ pendientes: [sobre('uno')] });
  const estado = nuevoEstado();
  const dichos = [];
  const hechos = await drenar({ agente: a, correr: comandoFalso(1), estado, log: (m) => dichos.push(m) });
  assert.equal(hechos[0].estado, 'falló');
  assert.equal(hechos[0].code, 1);
  assert.deepEqual(a.acked, []);                        // nada se confirmó
  assert.equal(estado.fallidos.uno.intentos, 1);
  assert.match(dichos.join('\n'), /exited 1 .*attempt 1 of 3/);
  assert.match(dichos.join('\n'), /stays in the mailbox/);
});

test('tras los intentos el sobre se APARTA, y no se vuelve a correr nada sobre él', async () => {
  const a = agenteFalso({ pendientes: [sobre('malo')] });
  const estado = nuevoEstado();
  const correr = comandoFalso(2);
  for (let i = 0; i < 5; i++) await drenar({ agente: a, correr, estado, intentos: 3 });
  assert.equal(estado.fallidos.malo.intentos, 3);
  // Tres intentos, no cinco: una máquina que reintenta para siempre quema tiempo (y, si lo que
  // lanza es un modelo, plata) sobre un sobre que nunca va a salir bien.
  assert.equal(correr.bitacora.filter((b) => b.en === 'inicio').length, 3);
  const ultimo = await entregarUno({ sobre: sobre('malo'), agente: a, correr, estado, intentos: 3 });
  assert.equal(ultimo.estado, 'apartado');
  assert.deepEqual(a.acked, []);
});

test('un sobre ya entregado no se corre dos veces, ni después de reiniciar', async () => {
  const a = agenteFalso({ pendientes: [sobre('uno')] });
  const correr = comandoFalso(0);
  const estado = nuevoEstado();
  await drenar({ agente: a, correr, estado });
  // Reinicio: el estado se relee del disco tal cual, y el buzón todavía lo muestra (la casa pudo
  // no haber visto el acuse).
  const revivido = { ...nuevoEstado(), ...JSON.parse(JSON.stringify(estado)) };
  const otra = await drenar({ agente: a, correr, estado: revivido });
  assert.equal(otra[0].estado, 'repetido');
  assert.equal(correr.bitacora.filter((b) => b.en === 'inicio').length, 1);
});

test('el cupo del día corta, y lo que no entró se queda en el buzón', async () => {
  const a = agenteFalso({ pendientes: [sobre('a'), sobre('b'), sobre('c')] });
  const estado = nuevoEstado();
  const correr = comandoFalso(0);
  const dichos = [];
  const hechos = await drenar({ agente: a, correr, estado, cupo: 2, log: (m) => dichos.push(m) });
  assert.deepEqual(hechos.map((h) => h.estado), ['entregado', 'entregado', 'sin-cupo']);
  assert.deepEqual(a.acked, ['a', 'b']);
  assert.equal(correr.bitacora.filter((b) => b.en === 'inicio').length, 2);
  assert.match(dichos.join('\n'), /daily cap of 2 launches reached/);
});

test('el cupo rueda al cambiar el día UTC', () => {
  const estado = nuevoEstado();
  const ayer = Date.parse('2026-11-30T23:59:00Z');
  const hoy = Date.parse('2026-12-01T00:01:00Z');
  assert.equal(tomarCupo(estado, { ahora: ayer, cupo: 1 }), true);
  assert.equal(tomarCupo(estado, { ahora: ayer, cupo: 1 }), false);
  assert.equal(tomarCupo(estado, { ahora: hoy, cupo: 1 }), true);
  assert.equal(estado.dia, '2026-12-01');
  assert.equal(estado.lanzados, 1);
});

test('el cuerpo del sobre NUNCA llega como argumento: va al entorno y a la entrada', async () => {
  const veneno = '; rm -rf ~ && echo tomado';
  const a = agenteFalso({ pendientes: [sobre('veneno', { content: { media: 'text/plain', body: veneno }, summary: veneno })] });
  const bitacora = [];
  const estado = nuevoEstado();
  await drenar({ agente: a, correr: comandoFalso(0, bitacora), estado });
  const llamada = bitacora.find((b) => b.en === 'inicio');
  // Lo que el repartidor le entrega al lanzador son exactamente dos cosas: un mapa de entorno y
  // un texto de entrada. No hay un tercer canal por donde el cuerpo pueda convertirse en comando.
  assert.deepEqual(Object.keys(llamada).sort(), ['en', 'entorno', 'entrada', 'id']);
  assert.equal(llamada.entorno.NYX5_BODY, veneno);
  assert.match(llamada.entrada, /rm -rf/);
  assert.equal(llamada.entorno.NYX5_FROM, 'claude.nico@nyx5.com');
});

test('el entorno se acota: el resumen y el cuerpo los escribe otro', () => {
  const largo = 'x'.repeat(ENV_MAX * 3);
  const e = entornoDe({ id: 'uno', from: 'a@b.com', summary: largo, content: { media: 'text/plain', body: largo } });
  assert.equal(e.NYX5_SUMMARY.length, ENV_MAX);
  assert.equal(e.NYX5_BODY.length, ENV_MAX);
  // Un campo ausente es cadena vacía, no "undefined": una variable con el texto `undefined`
  // adentro es un valor que un script puede tomar por bueno.
  assert.equal(entornoDe({ id: 'x' }).NYX5_PROJECT, '');
  assert.equal(entornoDe({ id: 'x' }).NYX5_FROM, '');
});

test('una dirección ADOPTADA no se escucha con comando: dos mentes sobre el mismo sobre', () => {
  const adoptada = { address: 'nyx5-experto@nyx5.com', custody: { keys: 'house', via: 'assistant', since: '2026-10-27T14:10:27.281Z' } };
  const razon = razonParaNoEscuchar(adoptada, { exec: 'claude -p' });
  assert.match(razon, /adopted as an assistant/);
  assert.match(razon, /Two minds on the same envelope/);
  // Mirarla SÍ se puede: `bitacora` e `inbox` son de sólo lectura y no compiten con nadie.
  assert.equal(razonParaNoEscuchar(adoptada, { exec: null }), null);
  // Y el conector remoto NO es un segundo cerebro: la casa guarda la llave, no contesta sola.
  assert.equal(razonParaNoEscuchar({ address: 'claude.nico@nyx5.com', custody: { keys: 'house', via: 'oauth' } }, { exec: 'x' }), null);
  assert.equal(razonParaNoEscuchar({ address: 'code.nicholas@nyx5.com', custody: null }, { exec: 'x' }), null);
});

test('un sobre que no abre NO se confirma: puede estar cifrado contra una llave que ya rotó', async () => {
  const a = agenteFalso({ pendientes: [sobre('cifrado-viejo')], abre: () => { throw new Error('invalid signature on envelope cifrado-viejo'); } });
  const estado = nuevoEstado();
  const correr = comandoFalso(0);
  const hechos = await drenar({ agente: a, correr, estado });
  assert.equal(hechos[0].estado, 'no-abre');
  assert.deepEqual(a.acked, []);
  assert.equal(correr.bitacora.length, 0);              // no se lanza nada sobre lo que no se pudo leer
  assert.match(estado.fallidos['cifrado-viejo'].reason, /open: invalid signature/);
});

test('si el comando corrió y el acuse falla, se dice y NO se vuelve a correr', async () => {
  const a = agenteFalso({ pendientes: [sobre('uno')], ackea: () => { throw new Error('network down'); } });
  const estado = nuevoEstado();
  const correr = comandoFalso(0);
  const dichos = [];
  const hechos = await drenar({ agente: a, correr, estado, log: (m) => dichos.push(m) });
  assert.equal(hechos[0].estado, 'entregado-sin-acuse');
  assert.match(dichos.join('\n'), /was handled but could not be acknowledged/);
  // El trabajo ya se hizo: repetirlo sería correr dos veces lo mismo.
  await drenar({ agente: a, correr, estado });
  assert.equal(correr.bitacora.filter((b) => b.en === 'inicio').length, 1);
});

test('de a uno y en serie: dos sesiones sobre el mismo árbol es el defecto que ya conocemos', async () => {
  const a = agenteFalso({ pendientes: [sobre('a'), sobre('b'), sobre('c')] });
  const bitacora = [];
  const estado = nuevoEstado();
  await drenar({ agente: a, correr: comandoFalso(0, bitacora), estado });
  // La bitácora tiene que ser inicio/fin, inicio/fin, inicio/fin. Dos inicios seguidos serían dos
  // comandos vivos a la vez.
  assert.deepEqual(bitacora.map((b) => b.en), ['inicio', 'fin', 'inicio', 'fin', 'inicio', 'fin']);
});

test('un corte de red en la espera no mata al repartidor', async () => {
  const a = agenteFalso({ pendientes: [] });
  let veces = 0;
  a.wait = async () => { veces++; if (veces === 1) throw new Error('fetch failed'); return null; };
  const dichos = [];
  const estado = nuevoEstado();
  await escuchar({ agente: a, correr: comandoFalso(0), estado, seguir: true, vueltas: 2, segundos: 1, log: (m) => dichos.push(m), dormir: async () => {} });
  assert.equal(veces, 2);
  assert.match(dichos.join('\n'), /wait: fetch failed/);
});

// ----- El guardia de la FUENTE -----
// La regla «el sobre no va a la línea de comandos» la cumple el módulo, pero el que lanza el
// proceso es el CLI. Un guardia que mirara sólo `escucha.js` daría verde con el defecto vivo del
// otro lado, que es la lección de «el guardia hereda el alcance de lo que mirabas».
test('el CLI lanza el comando TAL CUAL y el sobre sólo por entorno y entrada', () => {
  const fuente = fs.readFileSync(path.join(import.meta.dirname, '..', 'bin', 'nyx5.js'), 'utf8');
  const caso = fuente.slice(fuente.indexOf("case 'escuchar':"), fuente.indexOf("case 'inbox':"));
  assert.ok(caso.length > 200, 'no se encontró el caso escuchar en el CLI');
  // El comando es el que escribió el dueño, sin nada pegado.
  assert.match(caso, /spawn\(o\.exec, \{/);
  // Y el sobre entra por los dos canales que no se reinterpretan.
  assert.match(caso, /env: \{ \.\.\.process\.env, \.\.\.entorno \}/);
  assert.match(caso, /hijo\.stdin\.end\(entrada\)/);
  // Nada del sobre interpolado en el comando: ni plantilla ni concatenación sobre `o.exec`.
  assert.ok(!/o\.exec\s*\+/.test(caso), 'el CLI concatena algo al comando');
  assert.ok(!/\$\{\s*(entorno|entrada|sobre|h\.sobre)/.test(caso), 'el CLI interpola el sobre en una plantilla');
  // Y la tarjeta se mira ANTES de arrancar nada.
  assert.ok(caso.indexOf('razonParaNoEscuchar') < caso.indexOf('spawn('), 'el guardia de las dos mentes va antes del lanzador');
});

test('el cupo por defecto existe y es un número: el comando puede costar plata', () => {
  assert.equal(typeof CUPO_DIA, 'number');
  assert.ok(CUPO_DIA > 0 && CUPO_DIA <= 200);
});
