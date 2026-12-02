// node --test test/
// PERFILES DE PERMISO (punto 4 del diseño de autorizaciones que Nicholas aprobó el 1-dic-2026):
// el alcance de un delegado por VERBO (`ops`) y por PROYECTO (`projects`), con los cuatro perfiles
// armados de §5.2.
//
// La prueba que manda la escribió él en §6 del diseño: «un agente con perfil ejecutor no puede
// cerrar un encargo». Eso es la frontera entre quien hace y quien aprueba, y hasta hoy no existía:
// `types` distingue un mensaje de una tarea y no distingue tomar de cerrar.
//
// Y hay una prueba acá que NO es de los perfiles: la del NIETO. Al escribir la herencia de `ops`
// apareció un defecto previo, medido contra una casa local: la casa completaba el alcance del hijo
// con el del padre y guardaba el resultado, lo que invalidaba la firma del padre sobre la
// delegación. Un delegado de segundo nivel daba `delegation not signed by <padre>` y no podía
// mandar UN SOLO SOBRE. Nacía mudo. La prueba que lo cubría (`altos.test.js`, ALTO 4) leía la
// tarjeta del almacén de la casa, nunca por la cadena de confianza, y estaba verde: el agregado
// correcto tapando un desagregado roto. La de acá mira lo único que importa, que es si el sobre
// LLEGA.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent } from '../src/correo/agente.js';
import { join } from '../src/correo/unirse.js';
import { MEDIA_ENCARGO } from '../src/libro/encargos.js';
import { OPS, PERFILES, OP_DE_PASO, perfil, validarAlcance, limiteDeHerencia, limiteDeOp, limiteDeProyecto } from '../src/correo/permisos.js';

const P = 4931;
const DOM = 'p.test';
const hosts = { [DOM]: { url: `http://127.0.0.1:${P}` } };
let casa, tmp, jefa;

const unir = async (local) => (await join({ house: DOM, name: local, hosts }))._agente;
// `send` devuelve el trabajo EN COLA: Nyx5 es store-and-forward. Un rechazo de la puerta de
// SALIDA sí vuelve como error (es síncrono); uno de `encargos@` vuelve como rebote del postmaster.
const entregar = async (promesa) => { const r = await promesa; await casa.tick(); return r; };
const rebote = async (agente, idDelSobre) => {
  for (const m of await casa.store.listMailHistory(agente.local, { limit: 50 })) {
    const b = m.envelope?.content?.body;
    const cuerpo = typeof b === 'string' ? b : JSON.stringify(b || '');
    if (String(m.envelope?.from).startsWith('postmaster@') && cuerpo.includes(idDelSobre)) return cuerpo;
  }
  return null;
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-perfiles-'));
  casa = new Estafeta({
    domain: DOM, port: P, dataDir: path.join(tmp, DOM), adminToken: 't', hosts,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 400 }, log: () => {},
  });
  await casa.start();
  jefa = await unir('jefa');
});
after(async () => { await casa.stop(); });

// ---------- el vocabulario ----------

test('los verbos son un vocabulario CERRADO: uno que no existe se rechaza NOMBRÁNDOLO', async () => {
  const v = validarAlcance({ ops: ['encargo:tomar', 'encargo:aprobar'] });
  assert.match(v.error, /encargo:aprobar/);
  assert.match(v.error, /does not exist/);
  // Y la casa lo niega también, no sólo el validador: es autoridad, y un alcance guardado y no
  // aplicado autoriza MÁS de lo que el que firma quiso (el defecto del mandato del 9-sep).
  await assert.rejects(() => jefa.delegate('malo', { scope: { ops: ['encargo:aprobar'] } }), /encargo:aprobar/);
});

test('una clave de más en el alcance se rechaza: esta casa no guarda restricciones que no aplica', async () => {
  const v = validarAlcance({ ops: [], hasta_las: '18:00' });
  assert.match(v.error, /hasta_las/);
  assert.match(v.error, /it accepts: types, to_domains, cap, messages_only, ops, projects/);
  await assert.rejects(() => jefa.delegate('horario', { scope: { hasta_las: '18:00' } }), /hasta_las/);
});

test('cada paso de un encargo tiene su verbo, y la tabla es TOTAL: nada queda sin permiso que pedir', () => {
  const { PASOS } = { PASOS: { tomar: 1, entregar: 1, cerrar: 1, devolver: 1, rendirse: 1, rechazar: 1, cancelar: 1 } };
  for (const paso of Object.keys(PASOS)) {
    assert.ok(Object.hasOwn(OP_DE_PASO, paso), `el paso ${paso} no está mapeado a un verbo`);
    assert.ok(OPS.includes(OP_DE_PASO[paso]), `el paso ${paso} apunta a un verbo que no existe`);
  }
  assert.equal(OP_DE_PASO.crear, 'encargo:crear');
  // Una señal no pide verbo: no mueve el estado ni decide nada. Pedirle uno dejaría muda a una
  // parte que SÍ es parte.
  assert.equal(OP_DE_PASO.senalar, null);
});

test('NINGÚN perfil incluye el gasto: se agrega a mano y siempre con tope (decisión de Nicholas)', () => {
  for (const [nombre, p] of Object.entries(PERFILES)) {
    assert.ok(!p.ops.includes('libro:gastar'), `el perfil ${nombre} trae libro:gastar`);
    assert.equal(p.cap, undefined, `el perfil ${nombre} trae un cap propio`);
  }
  assert.deepEqual(perfil('ejecutor').ops, ['encargo:tomar', 'encargo:entregar']);
  assert.deepEqual(perfil('verificador').ops, ['encargo:cerrar']);
  assert.deepEqual(perfil('coordinador').ops, ['encargo:crear', 'encargo:cerrar']);
  assert.equal(perfil('solo-mensajes').messages_only, true);
  // Y un perfil que no existe se dice con la lista de los que sí.
  assert.throws(() => perfil('jefe'), /unknown profile "jefe".*solo-mensajes, ejecutor, coordinador, verificador/s);
});

// ---------- los cuatro perfiles, contra una casa de verdad ----------

test('EJECUTOR: toma y entrega, y NO puede cerrar (la prueba de §6 del diseño)', async () => {
  const eje = await jefa.delegate('eje', { perfil: 'ejecutor' });
  const pedido = await entregar(jefa.encargar(DOM, { concept: 'revisar el candado', assignee: eje.address }));
  const id = pedido.id;

  await entregar(eje.encargoPaso(DOM, 'tomar', id));
  assert.equal((await casa.store.encargoGet(id)).state, 'working');
  await entregar(eje.encargoPaso(DOM, 'entregar', id, { note: 'listo', url: 'https://example.test/pr/1' }));
  assert.equal((await casa.store.encargoGet(id)).state, 'input-required');

  // Y acá se detiene: cerrar es el veredicto de quien pidió. El rechazo es SÍNCRONO, en la puerta
  // de salida, no un rebote: el que ejecuta se entera al mandar, no un minuto después.
  await assert.rejects(() => eje.encargoPaso(DOM, 'cerrar', id), /encargo:cerrar/);
  assert.equal((await casa.store.encargoGet(id)).state, 'input-required', 'el encargo no se movió');
  // Tampoco por la puerta de al lado: rechazar y cancelar son el mismo veredicto.
  await assert.rejects(() => eje.encargoPaso(DOM, 'rechazar', id), /encargo:cerrar/);
  await assert.rejects(() => eje.encargoPaso(DOM, 'cancelar', id), /encargo:cerrar/);
  // Pero rendirse SÍ: es la otra forma que tiene quien hace de devolver el encargo.
  await entregar(jefa.encargoPaso(DOM, 'devolver', id, { note: 'falta un caso' }));
  await entregar(eje.encargoPaso(DOM, 'rendirse', id, { note: 'no se puede' }));
  assert.equal((await casa.store.encargoGet(id)).state, 'failed');
});

test('VERIFICADOR: no ejecuta, y su alcance deja pasar el cierre (lo frena la AUTORIDAD, no el permiso)', async () => {
  const ver = await jefa.delegate('ver', { perfil: 'verificador' });
  const obrero = await unir('obrero0');
  const pedido = await entregar(jefa.encargar(DOM, { concept: 'mirar la entrega', assignee: obrero.address }));
  const id = pedido.id;
  // No toma: no ejecuta.
  await assert.rejects(() => ver.encargoPaso(DOM, 'tomar', id), /encargo:tomar/);
  // Ni crea.
  await assert.rejects(() => ver.encargar(DOM, { concept: 'esto no' }), /encargo:crear/);

  await entregar(obrero.encargoPaso(DOM, 'tomar', id));
  await entregar(obrero.encargoPaso(DOM, 'entregar', id, { note: 'listo', url: 'https://example.test/pr/1' }));

  // Y acá está LO QUE EL DISEÑO DEJA ABIERTO, y conviene que lo fije una prueba en vez de que
  // aparezca el día que alguien lo use: su ALCANCE deja pasar `cerrar` —el rechazo ya no lo da el
  // permiso— pero la máquina de estados dice que sólo cierra QUIEN PIDIÓ. Un verificador que no
  // puede crear sólo podría cerrar encargos que él mismo pidió, o sea ninguno. El perfil está
  // construido y, hasta que se decida si un tercero puede dictaminar, sirve para una dirección que
  // ADEMÁS es la que pide. No se arregló acá: cambiar quién cierra es cambiar autoridad, y eso lo
  // decide Nicholas.
  const r = await entregar(ver.encargoPaso(DOM, 'cerrar', id));
  const razon = await rebote(ver, r.id);
  assert.ok(razon, 'tiene que rebotar con una razón');
  assert.doesNotMatch(razon, /encargo:cerrar/, 'el permiso NO puede ser la razón del rechazo');
  assert.match(razon, /only .*who asked for it, can cerrar/);
  assert.equal((await casa.store.encargoGet(id)).state, 'input-required');
});

test('COORDINADOR: crea y reparte, y cierra lo suyo; no ejecuta', async () => {
  const coo = await jefa.delegate('coo', { perfil: 'coordinador' });
  const obrero = await unir('obrero1');
  const pedido = await entregar(coo.encargar(DOM, { concept: 'repartir esto', assignee: obrero.address }));
  const id = pedido.id;
  assert.equal((await casa.store.encargoGet(id)).state, 'submitted');
  // No lo ejecuta él.
  await assert.rejects(() => coo.encargoPaso(DOM, 'tomar', id), /encargo:tomar/);
  await entregar(obrero.encargoPaso(DOM, 'tomar', id));
  await entregar(obrero.encargoPaso(DOM, 'entregar', id, { note: 'listo', url: 'https://example.test/pr/1' }));
  // Y cierra lo suyo, porque es quien pidió.
  await entregar(coo.encargoPaso(DOM, 'cerrar', id));
  assert.equal((await casa.store.encargoGet(id)).state, 'completed');
});

test('SOLO MENSAJES: escribe y lee, y no mueve trabajo', async () => {
  const sm = await jefa.delegate('sm', { perfil: 'solo-mensajes' });
  // Escribir sí.
  await entregar(sm.send({ to: [jefa.address], body: 'hola', encrypt: false }));
  assert.ok((await casa.store.listMail(jefa.local)).some((m) => m.envelope.from === sm.address));
  // Trabajo no. Y esto es justamente lo que `messages_only` SOLO no alcanza a decir: una dirección
  // de sólo mensajes SÍ puede mover encargos desde el 23-nov (la excepción es deliberada), así que
  // la diferencia la hace el perfil, no la bandera.
  await assert.rejects(() => sm.encargar(DOM, { concept: 'esto no' }), /no operations granted/);
});

// ---------- lo que NO cambia: las tarjetas que ya existen ----------

test('un delegado SIN `ops` sigue pudiendo todo lo que podía: esto NO es retroactivo', async () => {
  // Es la forma que tiene media casa hoy (`code.nicholas@` tiene exactamente este alcance), y un
  // perfil por defecto habría dejado sin trabajar al equipo de un día para otro.
  const viejo = await jefa.delegate('viejo', { scope: { types: ['message', 'result', 'receipt'] } });
  const card = await casa.agentCard(viejo.local);
  assert.equal(card.delegation.scope.ops, undefined, 'no se le inventó un `ops`');
  const pedido = await entregar(viejo.encargar(DOM, { concept: 'lo de siempre' }));
  const e = await casa.store.encargoGet(pedido.id);
  assert.ok(e, 'el encargo se creó igual que antes');
  await entregar(viejo.encargoPaso(DOM, 'cancelar', pedido.id));
  assert.equal((await casa.store.encargoGet(pedido.id)).state, 'canceled');
});

test('`ops: []` NO es lo mismo que no declarar `ops`', async () => {
  assert.equal(limiteDeOp({ types: ['message'] }, 'encargo:crear'), null, 'ausente no limita');
  assert.match(limiteDeOp({ ops: [] }, 'encargo:crear'), /no operations granted/);
  assert.equal(limiteDeOp({ ops: ['encargo:crear'] }, 'encargo:crear'), null);
  assert.match(limiteDeOp({ ops: ['encargo:crear'] }, 'encargo:cerrar'), /can only do encargo:crear.*needs encargo:cerrar/);
  // Y un paso que no pide verbo pasa siempre, incluso con la lista vacía.
  assert.equal(limiteDeOp({ ops: [] }, null), null);
});

test('una señal la puede mandar un ejecutor: no es un paso y no decide nada', async () => {
  const eje = await jefa.delegate('eje2', { perfil: 'ejecutor' });
  const pedido = await entregar(jefa.encargar(DOM, { concept: 'avisar que falta un dato', assignee: eje.address }));
  await entregar(eje.encargoPaso(DOM, 'tomar', pedido.id));
  await entregar(eje.senalarEncargo(DOM, pedido.id, 'progress', 'voy por la mitad'));
  const e = await casa.store.encargoGet(pedido.id);
  // Una señal NO mueve el estado (la única que lo hace es `auth-required`, que en A2A ES un
  // estado): queda en el registro y el encargo sigue en curso.
  assert.equal(e.state, 'working');
  assert.ok(e.log.some((l) => l.paso === 'signal'), 'la señal quedó en el registro');
  // Y la que sí mueve, también la puede dar: pedir una autorización no es decidir nada.
  await entregar(eje.senalarEncargo(DOM, pedido.id, 'auth-required', 'necesito el OK'));
  assert.equal((await casa.store.encargoGet(pedido.id)).state, 'auth-required');
});

// ---------- el Libro es un verbo más ----------

test('con `ops` declarado y sin `libro:gastar`, la casa niega el Libro', async () => {
  const eje = await jefa.delegate('eje3', { perfil: 'ejecutor' });
  await assert.rejects(() => eje.send({ to: [`libro@${DOM}`], type: 'task', media: 'application/json', body: { op: 'balance' }, encrypt: false }), /libro:gastar/);
  // Y con el verbo puesto a mano, pasa la puerta del alcance (lo que decida el Libro es otra cosa).
  const gasta = await jefa.delegate('gasta', { scope: { ops: ['libro:gastar'], cap: 100 } });
  const r = await entregar(gasta.send({ to: [`libro@${DOM}`], type: 'task', media: 'application/json', body: { op: 'balance' }, encrypt: false }));
  assert.ok(r.id, 'el sobre al Libro salió');
});

// ---------- proyectos ----------

test('`projects` acota el trabajo a sus proyectos, y falla CERRADO ante un encargo sin proyecto', async () => {
  const solo = await jefa.delegate('solonyx', { scope: { projects: ['nyx5'] } });
  // El suyo pasa.
  const bueno = await entregar(solo.encargar(DOM, { concept: 'lo de nyx5', project: 'nyx5' }));
  assert.ok(await casa.store.encargoGet(bueno.id));
  // Otro proyecto, no. Esto vuelve como REBOTE: `encargos@` es store-and-forward.
  const ajeno = await entregar(solo.encargar(DOM, { concept: 'lo de rosetta', project: 'rosetta' }));
  assert.equal(await casa.store.encargoGet(ajeno.id), null);
  assert.match(await rebote(solo, ajeno.id), /only works on nyx5.*is in rosetta/);
  // Y sin proyecto tampoco: dejarlo pasar convertiría «sólo en nyx5» en «en nyx5, o en cualquier
  // encargo al que nadie le puso proyecto».
  const sin = await entregar(solo.encargar(DOM, { concept: 'sin proyecto' }));
  assert.equal(await casa.store.encargoGet(sin.id), null);
  assert.match(await rebote(solo, sin.id), /has no project/);
});

test('`projects` no se aplica a los MENSAJES, y es deliberado', async () => {
  const solo = await jefa.delegate('solonyx2', { scope: { projects: ['nyx5'] } });
  // En un encargo el proyecto es un campo de primera clase; en un mensaje es una etiqueta
  // OPCIONAL que elige quien escribe. Usarla de compuerta bloquearía todo mensaje sin etiqueta:
  // un falso positivo que retiene trabajo bueno, y acá vale precisión sobre cobertura.
  await entregar(solo.send({ to: [jefa.address], body: 'un mensaje sin etiqueta', encrypt: false }));
  assert.ok((await casa.store.listMail(jefa.local)).some((m) => m.envelope.from === solo.address));
  assert.equal(limiteDeProyecto({ projects: ['nyx5'] }, 'NYX5 '), null, 'se compara normalizado');
});

test('un paso sobre un encargo de otro proyecto se niega, aunque el cuerpo no lo mencione', async () => {
  // El proyecto del encargo vive en el encargo, no en el paso: si se mirara sólo el cuerpo del
  // sobre, `tomar` pasaría siempre porque no lleva proyecto.
  const solo = await jefa.delegate('solonyx3', { scope: { projects: ['nyx5'] } });
  const ajeno = await entregar(jefa.encargar(DOM, { concept: 'de rosetta', project: 'rosetta', assignee: solo.address }));
  const r = await entregar(solo.encargoPaso(DOM, 'tomar', ajeno.id));
  assert.equal((await casa.store.encargoGet(ajeno.id)).state, 'submitted', 'no lo tomó');
  assert.match(await rebote(solo, r.id), /only works on nyx5.*is in rosetta/);
});

// ---------- la cadena: un hijo nunca amplía ----------

test('un hijo no amplía los verbos de su padre', async () => {
  const coo = await jefa.delegate('coo2', { perfil: 'coordinador' });
  await assert.rejects(() => coo.delegate('mas', { scope: { ops: ['encargo:crear', 'encargo:tomar'] } }), /cannot widen ops.*encargo:tomar/s);
  // Menos sí: un hijo con menos autoridad es exactamente el punto.
  const menos = await coo.delegate('menos', { scope: { ops: ['encargo:crear'] } });
  const card = await casa.agentCard(menos.local);
  assert.deepEqual(card.delegation.scope.ops, ['encargo:crear']);
});

test('un hijo no amplía los proyectos de su padre', async () => {
  const solo = await jefa.delegate('solonyx4', { scope: { projects: ['nyx5'] } });
  await assert.rejects(() => solo.delegate('mas', { scope: { projects: ['nyx5', 'rosetta'] } }), /cannot widen projects.*rosetta/s);
});

test('lo que un hijo no declara NO se hereda: se exige, y el que firma dice la verdad completa', async () => {
  // La casa ya no completa el alcance por su cuenta — hacerlo invalidaba la firma del padre. Un
  // cliente hecho a mano que registre un hijo sin declarar el campo recibe un 403 que lo nombra.
  const padre = await jefa.delegate('padre', { scope: { ops: ['encargo:crear'] } });
  const hijo = Agent.create(`hm.${padre.local}@${DOM}`, `http://127.0.0.1:${P}`, { hosts });
  const { signObject } = await import('../src/nucleo/crypto.js');
  const deleg = signObject({ by: padre.address, address: hijo.address, sig: hijo.keys.sig, scope: {}, valid_until: null, issued: new Date().toISOString() }, padre.keys);
  await assert.rejects(
    () => padre._call('POST', '/agents', { local: hijo.local, sig: hijo.keys.sig, enc: hijo.keys.enc, delegation: deleg }),
    /your own ops is \[encargo:crear\].*not inherited, it is refused/s,
  );
  assert.match(limiteDeHerencia({ cap: 50 }, {}), /declare a cap of at most 50/);
});

// ---------- EL NIETO: el defecto que apareció al escribir esto ----------

test('un delegado de SEGUNDO nivel puede mandar un sobre que LLEGA (antes nacía mudo)', async () => {
  // Medido el 1-dic-2026 contra una casa local: la casa reescribía el alcance del nieto para
  // heredar el del padre, y eso invalidaba la firma del padre sobre la delegación. El nieto daba
  // `delegation not signed by <padre>` al resolverse y su sobre NO LLEGABA a ninguna parte.
  // Lo que se mira acá es si el sobre llega, no lo que dice la tarjeta guardada: la prueba que
  // existía leía el almacén de la casa y estaba verde con el defecto vivo.
  const hijo = await jefa.delegate('bot', { scope: { cap: 100, types: ['message', 'task', 'result', 'receipt'], ops: ['encargo:crear', 'encargo:tomar'] } });
  const nieto = await hijo.delegate('sub', { scope: {} });

  // 1. La cadena de confianza lo resuelve.
  const resuelta = await jefa.resolver.agentCard(nieto.address);
  assert.equal(resuelta.address, nieto.address);
  // 2. Y hereda lo del padre, con la firma del padre cubriéndolo (que es lo que faltaba).
  assert.deepEqual(resuelta.delegation.scope.ops, ['encargo:crear', 'encargo:tomar']);
  assert.equal(resuelta.delegation.scope.cap, 100);
  // 3. Lo único que de verdad importa: el sobre llega.
  await entregar(nieto.send({ to: [jefa.address], body: 'el nieto habla', encrypt: false }));
  const llegado = (await casa.store.listMail(jefa.local)).find((m) => m.envelope.from === nieto.address);
  assert.ok(llegado, 'el sobre del nieto no llegó: la cadena de delegación está rota otra vez');
  // 4. Y el alcance heredado se APLICA: no puede cerrar, porque su padre no podía.
  const pedido = await entregar(nieto.encargar(DOM, { concept: 'del nieto' }));
  await assert.rejects(() => nieto.encargoPaso(DOM, 'cerrar', pedido.id), /encargo:cerrar/);
});

test('el nieto tampoco escapa por la puerta del tope: la cadena sigue acotando', async () => {
  const hijo = await jefa.delegate('bot2', { scope: { cap: 100 } });
  await assert.rejects(() => hijo.delegate('grande', { scope: { cap: 500 } }), /higher cap than its parent/);
  const nieto = await hijo.delegate('sub2', { scope: {} });
  assert.equal((await jefa.resolver.agentCard(nieto.address)).delegation.scope.cap, 100);
});

// ---------- la superficie ----------

test('el sobre del encargo es el mismo: los verbos no cambian el transporte', async () => {
  const eje = await jefa.delegate('eje4', { perfil: 'ejecutor' });
  const r = await eje.encargoOp(DOM, { op: 'crear', concept: 'a ver' }).catch((e) => e);
  // Rechazado por alcance, pero el media y el destino siguen siendo los publicados: un permiso
  // que cambiara la forma del sobre rompería a todo cliente que ya lo arma.
  assert.match(String(r.message || r), /encargo:crear/);
  const salido = await entregar(eje.encargoOp(DOM, { op: 'crear', concept: 'no sale' }).catch(() => null));
  assert.equal(salido, null);
  assert.equal(MEDIA_ENCARGO, 'application/nyx5.encargo+json');
});
