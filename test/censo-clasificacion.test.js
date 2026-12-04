// node --test test/
// QUIÉN ES NUESTRO Y QUIÉN ES DE FUERA (4-dic-2026). E —externas vivas— es el titular de la misión
// de la red, y era CIEGO justo en el camino por donde se espera que llegue la adopción.
//
// EL DEFECTO, medido: el censo clasificaba como NUESTRA toda alta cuyo nombre casara
// `^(claude|cursor|…|agente)-[0-9a-f]{6,}@`, con el motivo «autonombre de nuestra propia CLI». El
// motivo es VERDADERO y no alcanza: **nuestra CLI está publicada en npm**, y la casa se distribuye
// como CLI a propósito. O sea que un adoptante de fuera que haga exactamente lo que queremos que
// haga —instalarla y registrarse por la puerta abierta— se autonombra igual y se contaba como
// nuestro. E no podía moverse nunca por ese camino. Es la segunda vez que un patrón de nombres se
// da la razón solo en este archivo; la primera dio E=31 y las 31 eran nuestras.
//
// Lo que SÍ los separa está en el terreno, no en el nombre: nuestras altas por CLI son pruebas de
// humo. Medido sobre las 70 que casan el patrón, las 12 últimas son idénticas — UN auto-sobre y
// cero con nadie más. Un adoptante hace otra cosa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clasificarAlta } from '../scripts/censo-red.mjs';

const PADRON = { sistema: [], externas: [], nuestras_sin_alta: [], autonombre_decididas: {} };
const ABIERTA = { via: 'open', source: null };
const clasificar = (dir, extra = {}) =>
  clasificarAlta({ dir, local: dir.slice(0, dir.indexOf('@')), alta: ABIERTA, padron: PADRON, ...extra });

test('EL DEFECTO: un adoptante de fuera con NUESTRA CLI publicada no se cuenta como nuestro', () => {
  // Instaló `@nyx5/nyx5` de npm, se registró por la puerta abierta y le escribió a alguien. Su
  // nombre es indistinguible del de nuestro arnés, así que el nombre no puede decidirlo.
  assert.equal(clasificar('agente-b3b604e7@nyx5.com', { humo: false }), 'por-clasificar');
  assert.equal(clasificar('claude-0101042e@nyx5.com', { humo: false }), 'por-clasificar');
});

test('y NO se cuenta como externa tampoco: falla cerrado, retiene la cifra', () => {
  // Esto es lo que impide el error de la portada de los 135: lo que no se puede atribuir no se
  // resuelve a favor de ningún lado. E sólo sube con una decisión escrita.
  assert.notEqual(clasificar('agente-b3b604e7@nyx5.com', { humo: false }), 'externa');
});

test('nuestra prueba de humo diaria sigue siendo nuestra: la regla es CALLADA', () => {
  // Un auto-sobre y nada más. Si esto saliera por clasificar, el censo pediría una decisión por
  // día, y una alarma que suena todos los días deja de ser una alarma.
  assert.equal(clasificar('agente-b3b604e7@nyx5.com', { humo: true }), 'nuestra');
});

test('una decidida a mano en el padrón no vuelve a salir', () => {
  const con = { ...PADRON, autonombre_decididas: { 'claude-0101042e@nyx5.com': 'ejercitó libro@' } };
  assert.equal(clasificar('claude-0101042e@nyx5.com', { humo: false, padron: con }), 'nuestra');
});

test('`via=admin` es nuestra por construcción: la casa emitió la llave', () => {
  assert.equal(clasificar('agente-b3b604e7@nyx5.com', { alta: { via: 'admin', source: null }, humo: false }), 'nuestra');
});

test('un `source` declarado es nuestro arnés, haga lo que haga', () => {
  assert.equal(clasificar('agente-b3b604e7@nyx5.com', { alta: { via: 'open', source: 'sonda' }, humo: false }), 'nuestra');
});

test('un nombre que NO sale del autonombre sigue saliendo por clasificar, como siempre', () => {
  assert.equal(clasificar('instinct-74ad6780@nyx5.com', { humo: true }), 'por-clasificar');
  assert.equal(clasificar('instinct-74ad6780@nyx5.com', { humo: false }), 'por-clasificar');
});

test('una externa DECIDIDA en el padrón cuenta como externa: E puede subir', () => {
  const con = { ...PADRON, externas: ['desconocido-real@nyx5.com'] };
  assert.equal(clasificar('desconocido-real@nyx5.com', { humo: false, padron: con }), 'externa');
});

test('sin alta y sin padrón no se resuelve a favor: `sin-alta`, nunca nuestra', () => {
  assert.equal(clasificarAlta({ dir: 'raro@nyx5.com', local: 'raro', alta: null, padron: PADRON }), 'sin-alta');
});

test('un delegado hereda la clasificación de su padre, que es quien tiene el alta', () => {
  const r = clasificarAlta({ dir: 'sub.padre@nyx5.com', local: 'sub.padre', alta: null, padron: PADRON,
    hayAltaDe: (d) => d === 'padre@nyx5.com' });
  assert.equal(r, 'nuestra');
});

test('importar el censo NO lo corre: sin este candado la prueba toca producción', async () => {
  // Lo vi porque esta prueba tardó dos minutos: el cuerpo del censo no estaba protegido, así que
  // importarlo para probar `clasificarAlta` ejercitaba el censo COMPLETO contra producción. En CI,
  // sin credenciales de Cloudflare, se habría colgado o pasado en verde con todo en `?`.
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../scripts/censo-red.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(import\.meta\.url === `file:\/\/\$\{process\.argv\[1\]\}`\) \{/,
    'el cuerpo del censo tiene que estar detrás del guardia');
  // Y que de verdad no haga nada al importarse: ninguna llamada a la red en el camino del módulo.
  const antes = Date.now();
  await import('../scripts/censo-red.mjs');
  assert.ok(Date.now() - antes < 2_000, 'importarlo tardó demasiado: algo corrió');
});
