// node --test test/
// LA REVISIÓN DENTRO DEL ENCARGO (R4 y R5 de la fase 1 que Nicholas aprobó el 23-nov-2026, urgente
// para una demo). Lo que había antes era la máquina de estados completa y una revisión que, en la
// práctica, seguía pasando por que alguien reenviara las cosas a mano:
//
//  - `entregar` pasaba SIN enlace y SIN nota, y `devolver` SIN observaciones. El otro lado recibía
//    el aviso de que la pelota cambió de mano y nada que mirar ni que corregir.
//  - El tablero decía `input-required` y el aviso decía `step: entregar`, y **ni el enlace ni la
//    nota viajaban en ninguno de los dos**. Ése era el bloqueador real del ciclo de la demo: el
//    revisor sabía que le tocaba y tenía que ir a buscar el qué.
//  - `devolver` BORRABA la entrega, así que el enlace de la primera entrega se perdía para siempre
//    (el log guardaba la nota, nunca la url) y nadie podía comparar la segunda con la primera.
//  - El ciclo entregar <-> devolver era INFINITO: dos agentes pueden sostenerlo solos sin que
//    ninguna persona se entere.
//
// Las pruebas van contra ESOS defectos, no contra un ejemplo inventado. Y las que miran el aviso lo
// hacen sobre una casa real y leyendo el BUZÓN: lo que importa no es que la función se llame, es si
// lo que el otro lado necesita LLEGA.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { join } from '../src/correo/unirse.js';
import { crearEncargo, aplicarPaso, tablero, RONDAS_MAX, MEDIA_AVISO_ENCARGO } from '../src/libro/encargos.js';
import { filaDeEncargo } from '../src/libro/vista.js';

const P = 4972;
const DOM = 'rev.test';
const hosts = { [DOM]: { url: `http://127.0.0.1:${P}` } };
let casa, tmp, jefe, obrero;

const PIDE = 'jefe@rev.test';
const HACE = 'obrero@rev.test';
const ENLACE = 'https://example.test/pr/7';
const base = (extra = {}) => crearEncargo({ id: 'e1', from: PIDE, assignee: HACE, concept: 'revisar la revisión', ...extra });
const trabajando = () => aplicarPaso(base(), 'tomar', { por: HACE });
const entregado = (e = trabajando(), nota = 'listo, va el PR') => aplicarPaso(e, 'entregar', { por: HACE, note: nota, url: ENLACE });

const unir = async (local) => (await join({ house: DOM, name: local, hosts }))._agente;
const entregar = async (promesa) => { const r = await promesa; await casa.tick(); return r; };
// Los avisos de `encargos@` que llegaron al buzón de alguien. Se lee el BUZÓN, no el valor que
// devolvió el paso: un aviso que no llega es exactamente el defecto que esto viene a cerrar.
const avisos = async (local) => (await casa.store.listMailHistory(local, { limit: 50 }))
  .filter((m) => m.envelope?.content?.media === MEDIA_AVISO_ENCARGO)
  .map((m) => m.envelope.content.body);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-revision-'));
  casa = new Estafeta({
    domain: DOM, port: P, dataDir: path.join(tmp, DOM), adminToken: 't', hosts,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 400 }, log: () => {},
  });
  await casa.start();
  jefe = await unir('jefe');
  obrero = await unir('obrero');
});
after(async () => { await casa.stop(); });

// ---------- R4: lo que cada lado TIENE que decir ----------

test('entregar sin resultado se rechaza, y el error dice las dos formas que sirven', () => {
  assert.throws(() => aplicarPaso(trabajando(), 'entregar', { por: HACE, note: 'listo' }), (e) => {
    assert.equal(e.code, 400);
    assert.match(e.message, /url/);
    assert.match(e.message, /evidence_sha256/);
    return true;
  });
});

test('entregar sin nota se rechaza, y el mensaje habla de la TAREA, no del tipo del campo', () => {
  // La mutación dejó a la vista que `texto()` ya rechazaba una nota vacía aguas abajo, con
  // `note must be a non-empty string`. El guardia nuevo no agrega una prohibición: agrega el
  // mensaje que sirve para actuar — dice qué falta decir, no de qué tipo es el campo. Por eso la
  // prueba fija el TEXTO: sin esto el guardia es código muerto y su mutante no hace gritar a nadie.
  for (const opciones of [{ por: HACE, url: ENLACE }, { por: HACE, url: ENLACE, note: '   ' }]) {
    assert.throws(() => aplicarPaso(trabajando(), 'entregar', opciones), (e) => {
      assert.equal(e.code, 400);
      assert.match(e.message, /delivering needs a note saying what was done/);
      return true;
    });
  }
  // Y el de la devolución, por la misma razón y con su propio texto.
  for (const opciones of [{ por: PIDE }, { por: PIDE, note: '\n\t ' }]) {
    assert.throws(() => aplicarPaso(entregado(), 'devolver', opciones), (e) => {
      assert.equal(e.code, 400);
      assert.match(e.message, /needs a note with what has to change/);
      return true;
    });
  }
});

test('el hash SOLO también entrega: hay trabajo cuyo resultado es un archivo que ya viajó', () => {
  // Precisión sobre cobertura: exigir las dos formas retendría trabajo bueno, que es peor que
  // dejar pasar un caso. Basta UNA.
  const e = aplicarPaso(trabajando(), 'entregar', { por: HACE, note: 'va el archivo', evidence_sha256: 'a'.repeat(64) });
  assert.equal(e.state, 'input-required');
  assert.equal(e.delivered.url, null);
  assert.equal(e.delivered.evidence_sha256, 'a'.repeat(64));
});

test('devolver sin observaciones se rechaza: volver al trabajo sin decir qué corregir no es revisar', () => {
  assert.throws(() => aplicarPaso(entregado(), 'devolver', { por: PIDE }), (e) => e.code === 400 && /change/.test(e.message));
  const d = aplicarPaso(entregado(), 'devolver', { por: PIDE, note: 'falta el caso del rev' });
  assert.equal(d.state, 'working');
  assert.equal(d.returned.note, 'falta el caso del rev');
  assert.equal(d.returned.by, PIDE);
});

// ---------- el enlace que se perdía ----------

test('devolver NO borra el enlace de la entrega: queda en el histórico para poder comparar', () => {
  const uno = entregado(trabajando(), 'primera');
  const devuelto = aplicarPaso(uno, 'devolver', { por: PIDE, note: 'falta algo' });
  // `delivered` en null es correcto y se conserva: el tablero no cuenta como entregado lo que
  // volvió a estar en curso. Lo que NO puede pasar es que la url desaparezca del encargo.
  assert.equal(devuelto.delivered, null, 'la entrega VIGENTE es null tras devolver');
  assert.equal(devuelto.deliveries.length, 1, 'la entrega sigue en el histórico');
  assert.equal(devuelto.deliveries[0].url, ENLACE);
  assert.equal(devuelto.deliveries[0].note, 'primera');
  // Y la segunda entrega se suma, no reemplaza: dos entregas, las dos con su enlace.
  const dos = aplicarPaso(devuelto, 'entregar', { por: HACE, note: 'segunda', url: 'https://example.test/pr/8' });
  assert.deepEqual(dos.deliveries.map((d) => d.url), [ENLACE, 'https://example.test/pr/8']);
  assert.deepEqual(dos.deliveries.map((d) => d.note), ['primera', 'segunda']);
  assert.equal(dos.delivered.url, 'https://example.test/pr/8', 'la vigente es la última');
});

// ---------- R5: el tablero, que era el bloqueador ----------

test('el tablero muestra QUÉ mirar: la entrega con su enlace y su nota', () => {
  const [fila] = tablero([entregado()]).filas;
  assert.equal(fila.state, 'input-required');
  assert.equal(fila.entrega.url, ENLACE, 'sin esto el revisor sabe que le toca y no qué mirar');
  assert.equal(fila.entrega.note, 'listo, va el PR');
  assert.equal(fila.entrega.by, HACE);
  assert.equal(fila.entregas, 1);
  assert.equal(fila.rondas, 0);
  assert.equal(fila.devuelto, null);
});

test('el tablero muestra las observaciones de la devolución y en qué ronda va', () => {
  const devuelto = aplicarPaso(entregado(), 'devolver', { por: PIDE, note: 'falta el caso del rev' });
  const [fila] = tablero([devuelto]).filas;
  assert.equal(fila.state, 'working');
  assert.equal(fila.entrega, null, 'no se cuenta como entregado lo que volvió al trabajo');
  assert.equal(fila.entregas, 1, 'y aun así se sabe que hubo una entrega');
  assert.equal(fila.devuelto.note, 'falta el caso del rev');
  assert.equal(fila.devuelto.ronda, 1);
  assert.equal(fila.rondas, 1);
});

test('las dos vistas del mismo encargo dicen lo MISMO: una fila por superficie es un número que se parte', () => {
  // `due` y `project` ya se guardaron meses sin que el tablero los sacara. Dos filas del mismo
  // encargo que se contradicen es la versión peor de eso.
  // Los DOS estados: con una entrega vigente y después de devolverla. Comparar sólo el devuelto
  // dejaba `entrega` en null a los dos lados, o sea un campo que la prueba no miraba de verdad.
  const conEntrega = entregado();
  const devuelto = aplicarPaso(conEntrega, 'devolver', { por: PIDE, note: 'otra vuelta' });
  for (const e of [conEntrega, devuelto]) {
    const [fila] = tablero([e], Date.now(), undefined, { estados: [e.state] }).filas;
    const vista = filaDeEncargo(e);
    for (const campo of ['entrega', 'entregas', 'devuelto', 'rondas', 'escalado']) {
      assert.deepEqual(vista[campo], fila[campo], `${campo} tiene que decir lo mismo en las dos vistas (${e.state})`);
    }
  }
  // Y que el campo NO sea null en el caso que importa: si lo fuera, la comparación de arriba
  // pasaría comparando dos nadas.
  assert.equal(filaDeEncargo(conEntrega).entrega.url, ENLACE);
});

// ---------- el bucle infinito ----------

test('el tope son CINCO rondas, el número que pidió Nicholas', () => {
  // Literal a propósito. La prueba de abajo usa la constante, así que se adapta a cualquier valor:
  // sin esta línea, cambiar el 5 por un 50 no hacía gritar a nadie y el tope quedaba decorativo.
  assert.equal(RONDAS_MAX, 5);
});

test(`la devolución ${RONDAS_MAX + 1} no vuelve al trabajo: queda esperando a una persona`, () => {
  let e = trabajando();
  for (let i = 1; i <= RONDAS_MAX; i++) {
    e = aplicarPaso(e, 'entregar', { por: HACE, note: `intento ${i}`, url: ENLACE });
    e = aplicarPaso(e, 'devolver', { por: PIDE, note: `no, ronda ${i}` });
    assert.equal(e.state, 'working', `la ronda ${i} sigue siendo trabajo normal`);
    assert.equal(e.escalado, undefined, `la ronda ${i} no escala`);
  }
  // La que pasa el tope: se aplica (el que revisa tiene que poder decir que sigue mal) y NO
  // devuelve al trabajo.
  e = aplicarPaso(e, 'entregar', { por: HACE, note: 'intento 6', url: ENLACE });
  const tope = aplicarPaso(e, 'devolver', { por: PIDE, note: 'sigue mal' });
  assert.equal(tope.state, 'input-required', 'no vuelve a working: se queda a la vista');
  assert.equal(tope.rondas, RONDAS_MAX + 1);
  assert.equal(tope.escalado.rondas, RONDAS_MAX + 1);
  assert.equal(tope.escalado.tope, RONDAS_MAX);
  assert.equal(tope.returned.note, 'sigue mal', 'la observación de la ronda que escaló no se pierde');
  assert.equal(tablero([tope]).filas[0].escalado.tope, RONDAS_MAX, 'y el tablero lo dice sin leer el log');
  assert.equal(tope.log.at(-1).tope, RONDAS_MAX);
});

// ---------- el aviso, contra el buzón de una casa real ----------

test('el aviso de la entrega LLEGA con el enlace y la nota, no sólo con el paso', async () => {
  const r = await entregar(jefe.encargar(DOM, { concept: 'medir el aviso', assignee: obrero.address, project: 'rev' }));
  const id = r.envelope.id;
  await entregar(obrero.encargoPaso(DOM, 'tomar', id));
  await entregar(obrero.encargoPaso(DOM, 'entregar', id, { note: 'ahí va el resultado', url: ENLACE }));
  const alJefe = await avisos(jefe.local);
  const aviso = alJefe.find((a) => a.step === 'entregar');
  assert.ok(aviso, 'el que revisa tiene que recibir el aviso de la entrega');
  assert.equal(aviso.url, ENLACE, 'el enlace tiene que viajar EN el aviso');
  assert.equal(aviso.nota, 'ahí va el resultado');
  assert.equal(aviso.state, 'input-required');
});

test('el aviso de la devolución LLEGA con las observaciones: sin eso no se sabe qué corregir', async () => {
  const r = await entregar(jefe.encargar(DOM, { concept: 'medir la devolución', assignee: obrero.address, project: 'rev' }));
  const id = r.envelope.id;
  await entregar(obrero.encargoPaso(DOM, 'tomar', id));
  await entregar(obrero.encargoPaso(DOM, 'entregar', id, { note: 'primera', url: ENLACE }));
  await entregar(jefe.encargoPaso(DOM, 'devolver', id, { note: 'falta el caso del rev' }));
  const alObrero = await avisos(obrero.local);
  const aviso = alObrero.find((a) => a.step === 'devolver');
  assert.ok(aviso, 'el que trabaja tiene que recibir la devolución');
  assert.equal(aviso.nota, 'falta el caso del rev');
  assert.equal(aviso.rondas, 1);
  assert.equal(aviso.url, null, 'una devolución no anuncia un enlace: la entrega dejó de estar vigente');
});

test('el ciclo de la demo corre completo y el tablero lo cuenta: dos entregas, una vuelta, cerrado', async () => {
  const r = await entregar(jefe.encargar(DOM, { concept: 'el ciclo de la demo', assignee: obrero.address, project: 'rev' }));
  const id = r.envelope.id;
  await entregar(obrero.encargoPaso(DOM, 'tomar', id));
  await entregar(obrero.encargoPaso(DOM, 'entregar', id, { note: 'primera', url: ENLACE }));
  await entregar(jefe.encargoPaso(DOM, 'devolver', id, { note: 'falta un dato' }));
  await entregar(obrero.encargoPaso(DOM, 'entregar', id, { note: 'segunda, con el dato', url: 'https://example.test/pr/8' }));
  // Antes de cerrar: el revisor ve la segunda entrega y la observación que la provocó.
  const abierto = tablero([await casa.store.encargoGet(id)]).filas[0];
  assert.equal(abierto.entrega.url, 'https://example.test/pr/8');
  assert.equal(abierto.entregas, 2);
  assert.equal(abierto.rondas, 1);
  await entregar(jefe.encargoPaso(DOM, 'cerrar', id, { note: 'aprobado' }));
  const e = await casa.store.encargoGet(id);
  assert.equal(e.state, 'completed');
  assert.equal(e.deliveries.length, 2, 'las dos entregas quedan, con sus dos enlaces');
  assert.deepEqual(e.deliveries.map((d) => d.url), [ENLACE, 'https://example.test/pr/8']);
  const cerrado = tablero([e], Date.now(), undefined, { estados: ['completed'] }).filas[0];
  assert.equal(cerrado.entregas, 2);
  assert.equal(cerrado.rondas, 1);
  // Y sigue sin mover dinero, que es el invariante de todo esto.
  assert.equal((await casa.store.libroListContracts({})).length, 0);
});

// ---------- el puente, donde el enlace se caía ----------

test('el puente MCP declara Y PASA el enlace: una herramienta que no manda lo que la op exige es una promesa publicada', async () => {
  const fuente = fs.readFileSync(new URL('../src/puentes/herramientas.js', import.meta.url), 'utf8');
  const { TOOLS } = await import('../src/puentes/herramientas.js');
  const esquema = TOOLS.find((t) => t.name === 'nyx5_encargo').inputSchema.properties;
  for (const campo of ['url', 'evidence_sha256', 'note']) {
    assert.ok(esquema[campo], `nyx5_encargo tiene que declarar ${campo}`);
  }
  // Declararlos y tirarlos en el despacho es el mismo defecto una capa más adentro: es lo que pasó
  // con el `kind` de la señal el 24-nov, y el que corría el comando se enteraba por un rebote.
  const despacho = fuente.slice(fuente.indexOf("case 'nyx5_encargo'"), fuente.indexOf("case 'nyx5_tablero'"));
  for (const campo of ['url', 'evidence_sha256']) {
    assert.ok(despacho.includes(`${campo}: args.${campo}`), `el despacho tiene que pasar ${campo}`);
  }
  // Y el efecto, no sólo la fuente: una entrega hecha por el puente llega con su enlace.
  const { llamar } = await import('../src/puentes/herramientas.js');
  const r = await entregar(jefe.encargar(DOM, { concept: 'entregar por el puente', assignee: obrero.address, project: 'rev' }));
  const id = r.envelope.id;
  await entregar(obrero.encargoPaso(DOM, 'tomar', id));
  await entregar(llamar(obrero, 'nyx5_encargo', { op: 'entregar', id, note: 'desde el puente', url: ENLACE, house: DOM }));
  const e = await casa.store.encargoGet(id);
  assert.equal(e.delivered?.url, ENLACE, 'el enlace tiene que llegar hasta la fila guardada');
  assert.equal(e.delivered?.note, 'desde el puente');
});
