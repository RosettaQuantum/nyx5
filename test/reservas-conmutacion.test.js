// node --test test/
// LAS RESERVAS DE LA CONMUTACIÓN, Y EL DEFECTO QUE CASI DESPLEGUÉ (3-dic-2026).
//
// La pasada manual guardaba a quién se le habló en `scripts/conmutacion.json`, un archivo local.
// La pasada del reloj lo decide con una RESERVA en la base. **Son dos almacenes distintos**, así
// que encender el reloj con la base vacía le habría mandado un SEGUNDO mensaje a los 150 terceros
// a los que ya se les habló — justo lo que la reserva atómica existe para impedir, derrotada por
// tener el mismo estado en dos lugares.
//
// Lo que se prueba: que las reservas salgan de las DOS fuentes del archivo (la carta vieja vive en
// `dominios`, las nuevas en `cartas`), que un dominio que no es un dominio NO se escriba, y que el
// SQL no se pueda inyectar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reservasDe, sqlDe, sqlDeVerificacion, sqlDeContestados, DOMINIO_OK } from '../scripts/sembrar-reservas-conmutacion.mjs';
import { openLocalD1, sqliteAvailable } from '../src/nucleo/d1-local.js';

const KV = `CREATE TABLE nyx5_kv (ns TEXT NOT NULL, key TEXT NOT NULL, doc TEXT NOT NULL,
  expires INTEGER, created TEXT NOT NULL, PRIMARY KEY (ns, key));`;
const ESTADO = {
  dominios: { 'uno.ai': { estado: 'conmutado' }, 'dos.ai': { estado: 'no-salio' } },
  cartas: { invitacion: { 'uno.ai': { estado: 'conmutado' } } },
};
/** Corre el SQL de siembra sobre un SQLite de verdad y devuelve los dos números. */
async function sembrarYVerificar(sentencias, filas) {
  const db = openLocalD1();
  await db.exec(KV);
  for (const sql of sentencias) await db.exec(sql);
  const v = sqlDeVerificacion(filas);
  const r = await db.prepare(v.sql).first();
  return { ...r, esperado: v.esperado };
}

test('las reservas salen de las DOS fuentes: `dominios` es la carta `alcance`', () => {
  const { filas } = reservasDe({
    dominios: { 'uno.ai': { estado: 'conmutado' }, 'dos.ai': { estado: 'no-salio' } },
    cartas: { invitacion: { 'uno.ai': { estado: 'conmutado' } } },
  });
  assert.deepEqual(filas.map((f) => f.key).sort(), ['alcance:dos.ai', 'alcance:uno.ai', 'invitacion:uno.ai']);
  // El mismo dominio en dos cartas son DOS reservas: es lo que permite que el que recibió la
  // primera reciba la segunda y no una tercera copia de la primera.
  assert.equal(filas.filter((f) => f.key.endsWith('uno.ai')).length, 2);
});

test('un `no-salio` también se reserva: no hablarle de nuevo es la decisión, no un olvido', () => {
  const { filas } = reservasDe({ dominios: { 'x.ai': { estado: 'no-salio', code: 502 } } });
  assert.equal(filas.length, 1);
  assert.deepEqual(JSON.parse(filas[0].doc), { estado: 'no-salio', code: 502 });
});

test('lo que no es un dominio NO se escribe, y se dice cuál', () => {
  const { filas, rechazados } = reservasDe({ dominios: {
    'bien.ai': { estado: 'conmutado' },
    "mal'ai": { estado: 'conmutado' },
    'https://x.ai/a2a': { estado: 'conmutado' },
    'sin-punto': { estado: 'conmutado' },
    '': { estado: 'conmutado' },
  } });
  assert.deepEqual(filas.map((f) => f.key), ['alcance:bien.ai']);
  assert.equal(rechazados.length, 4);
});

test('el patrón del dominio no acepta comillas, esquemas ni rutas', () => {
  for (const malo of ["x'y.ai", 'https://x.ai', 'x.ai/a2a', 'x..ai', '-x.ai', 'x-.ai', 'x', 'X.AI']) {
    assert.ok(!DOMINIO_OK.test(malo), `${malo} no debería pasar`);
  }
  for (const bueno of ['x.ai', 'a-b.c-d.ai', 'sub.dom.example.com', 'x1.y2.ai']) {
    assert.ok(DOMINIO_OK.test(bueno), `${bueno} debería pasar`);
  }
});

test('el SQL sale en lotes y la comilla de un doc se escapa', () => {
  const filas = Array.from({ length: 130 }, (_, i) => ({ ns: 'conmutacion', key: `alcance:d${i}.ai`, doc: '{"estado":"conmutado"}' }));
  const lotes = sqlDe(filas, { porLote: 60, ahora: '2026-12-03T00:00:00.000Z' });
  assert.equal(lotes.length, 3);
  for (const l of lotes) assert.match(l, /^INSERT OR IGNORE INTO nyx5_kv \(ns, key, doc, expires, created\) VALUES /);
  assert.equal(lotes.join('').match(/\('conmutacion'/g).length, 130, 'no se pierde ni se repite ninguna');
  // Un doc con comilla —no viene de un dominio, pero puede venir de una razón ajena— se escapa.
  const [uno] = sqlDe([{ ns: 'conmutacion', key: 'alcance:x.ai', doc: `{"razon":"don't"}` }]);
  assert.match(uno, /don''t/);
  assert.ok(!/don't/.test(uno));
});

test('sin nada que sembrar no se emite SQL', () => {
  assert.deepEqual(sqlDe([]), []);
  assert.deepEqual(reservasDe({}).filas, []);
  assert.deepEqual(reservasDe(undefined).filas, []);
});

// ─── La verificación COMPARA EL CONJUNTO, no cuenta ────────────────────────────────────────────
// Corre contra SQLite de verdad (el emulador de D1), porque lo que se prueba es el SQL.

test('sembrado completo: los dos números dan lo esperado', { skip: !sqliteAvailable }, async () => {
  const { filas } = reservasDe(ESTADO);
  const r = await sembrarYVerificar(sqlDe(filas), filas);
  assert.equal(r.esperado, 3);
  assert.equal(r.total, 3);
  assert.equal(r.casan, 3);
});

test('EL DEFECTO: un dominio doblado en el camino deja el TOTAL intacto y el conjunto roto', { skip: !sqliteAvailable }, async () => {
  const { filas } = reservasDe(ESTADO);
  // Esto es `micrositío` por `micrositio`: mismo largo, invisible a cualquier chequeo de tamaño.
  // La reserva entra, el total da 3 — y `dos.ai` sigue sin reserva, así que el reloj le habla de
  // nuevo. Contar filas pasa en verde con el defecto vivo; comparar conjuntos grita.
  const torcidas = sqlDe(filas).map((sql) => sql.replace('dos.ai', 'dós.ai'));
  const r = await sembrarYVerificar(torcidas, filas);
  assert.equal(r.total, 3, 'el total NO caza el defecto: por eso no alcanza');
  assert.equal(r.casan, 2, 'la comparación de conjuntos SÍ lo caza');
  assert.notEqual(r.casan, r.esperado);
});

test('una reserva que no entró: los dos números bajan juntos', { skip: !sqliteAvailable }, async () => {
  const { filas } = reservasDe(ESTADO);
  const r = await sembrarYVerificar(sqlDe(filas.slice(0, 2)), filas);
  assert.equal(r.total, 2);
  assert.equal(r.casan, 2);
  assert.notEqual(r.casan, r.esperado);
});

test('la verificación no se puede inyectar: una comilla en la clave va escapada', () => {
  const { sql } = sqlDeVerificacion([{ key: "x'); DROP TABLE nyx5_kv; --" }]);
  assert.match(sql, /'x''\); DROP TABLE nyx5_kv; --'/);
  assert.equal(sql.split('DROP TABLE').length, 2); // sólo dentro del literal
});

// ─── MARCAR A LOS QUE CONTESTARON, y el defecto que lo hizo necesario ─────────────────────────
// Las 150 reservas entraron con un `INSERT ... SELECT` desde el registro propio de la casa, para
// que ningún dominio pasara por el contexto de un modelo. Ese registro sabe a QUIÉN se le habló y
// no sabe QUÉ contestó, así que el documento quedó en `sembrado-de-a2a-destino`: correcto como
// procedencia e INÚTIL como señal. El reloj manda la invitación leyendo `estado === 'conmutado'`,
// así que con eso los 35 que contestaron no la recibirían nunca y el embudo quedaría cerrado otra
// vez, en silencio. Esto marca SÓLO a los que contestaron.

test('sólo los que CONTESTARON se marcan; un error o un no-salió no', { skip: !sqliteAvailable }, async () => {
  const estado = {
    dominios: {
      'si.ai': { estado: 'conmutado', clase: 'message' },
      'no.ai': { estado: 'no-salio', code: 502 },
      'err.ai': { estado: 'error-del-otro', clase: 'error' },
    },
  };
  const { filas } = reservasDe(estado);
  // Lo que de verdad pasó en producción: los tres entraron con el documento de la procedencia.
  const sembrado = sqlDe(filas).map((s) => s.replace(/'\{[^']*\}'/g, `'{"estado":"sembrado-de-a2a-destino"}'`));
  const db = openLocalD1();
  await db.exec(KV);
  for (const sql of sembrado) await db.exec(sql);

  const c = sqlDeContestados(estado);
  assert.equal(c.esperado, 1);
  const r = await db.prepare(c.sql).run();
  assert.equal(r.meta.changes, 1, 'toca exactamente uno');

  const doc = async (k) => JSON.parse((await db.prepare('SELECT doc FROM nyx5_kv WHERE ns=? AND key=?').bind('conmutacion', k).first()).doc);
  assert.equal((await doc('alcance:si.ai')).estado, 'conmutado', 'la señal que lee el reloj');
  assert.equal((await doc('alcance:no.ai')).estado, 'sembrado-de-a2a-destino', 'no se toca');
  assert.equal((await doc('alcance:err.ai')).estado, 'sembrado-de-a2a-destino', 'un error NO contestó');
});

test('la marca NO crea reservas: una fila que no está no se inventa', { skip: !sqliteAvailable }, async () => {
  const estado = { dominios: { 'si.ai': { estado: 'conmutado' } } };
  const db = openLocalD1();
  await db.exec(KV);
  const r = await db.prepare(sqlDeContestados(estado).sql).run();
  assert.equal(r.meta.changes, 0);
  const n = await db.prepare("SELECT COUNT(*) AS n FROM nyx5_kv WHERE ns='conmutacion'").first();
  assert.equal(n.n, 0, 'un UPDATE no siembra: si no estaba, sigue sin estar');
});

test('sin nadie que haya contestado no se emite SQL', () => {
  const c = sqlDeContestados({ dominios: { 'no.ai': { estado: 'no-salio' } } });
  assert.equal(c.esperado, 0);
  assert.equal(c.sql, null);
});

test('la marca no se puede inyectar, y un no-dominio no entra', () => {
  const c = sqlDeContestados({ dominios: { "x'); DROP TABLE nyx5_kv; --": { estado: 'conmutado' }, 'ok.ai': { estado: 'conmutado' } } });
  assert.equal(c.esperado, 1, 'el que no es un dominio queda fuera');
  assert.ok(!c.sql.includes('DROP TABLE'));
});
