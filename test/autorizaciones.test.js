// node --test test/
// Autorizaciones: vigencia de una tarjeta y qué pasa cuando vence.
//
// Las dos pruebas de aquí están escritas contra defectos MEDIDOS en producción el 1-dic-2026, no
// contra ejemplos inventados:
//
//   1. La tarjeta de `code.nicholas@` venció el 30-nov y la casa siguió aceptando encargos para
//      ella. Tres encargos quedaron hasta OCHO DÍAS en el tablero como «atascado: nadie lo ha
//      tomado», que le echa la culpa al asignado de no contestar cuando lo que pasaba es que no
//      existía para la casa. El aviso de creación se fue al vacío y nada lo dijo.
//
//   2. No había procedimiento de renovación — ni `renovar`, ni `renew`, en todo el repositorio.
//      El único camino era re-registrar a mano, y la casa RECONSTRUYE la tarjeta con
//      `inbox: { policy: 'open', ...inbox }`: lo que no se manda no se conserva. Renovar sin
//      reinyectar el buzón convierte una lista blanca en un buzón abierto, en silencio y con la
//      casa certificándolo. Esa es la trampa que esta prueba vigila.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { join } from '../src/correo/unirse.js';

// Un puerto por prueba: compartirlo deja la segunda casa peleando con el cierre de la primera
// y el fallo sale como ECONNRESET, que no dice nada de lo que se está probando.
const DOM = 'autz.test';
const hostsDe = (p) => ({ [DOM]: { url: `http://127.0.0.1:${p}` } });
const ayer = () => new Date(Date.now() - 24 * 3600 * 1000).toISOString();
const manana = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString();

async function casa(p) {
  const e = new Estafeta({
    domain: DOM, port: p, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-autz-')),
    adminToken: 't', hosts: hostsDe(p), workerIntervalMs: 9999, policy: { registration: 'open' }, log: () => {},
  });
  await e.start();
  return e;
}

test('un encargo a una dirección vencida se rechaza con el motivo y la fecha', async () => {
  const P = 4184, hosts = hostsDe(P);
  const e = await casa(P);
  try {
    const padre = await join({ house: DOM, hosts, name: 'jefa' });
    const { Agent } = await import('../src/correo/agente.js');
    const jefa = await Agent.load(escribirLlave(padre), { hosts });

    const muerto = await jefa.delegate('vencido', { scope: { types: ['message'] }, valid_until: ayer() });
    const vivo = await jefa.delegate('vigente', { scope: { types: ['message'] }, valid_until: manana() });

    // El encargo viaja en un sobre, así que el rechazo NO vuelve en la llamada: vuelve como
    // rebote del postmaster al remitente, que es justo lo que pide el diseño («error explícito
    // al remitente»). Por eso se manda, se vacía la cola y se lee el buzón.
    await jefa.encargar(DOM, { concept: 'algo', assignee: muerto.address });
    await e.tick(); await e.tick();
    // El sobre viene envuelto (`{ via, from_verified, envelope }`), así que el remitente está en
    // `m.envelope.from` y no en `m.from`: filtrar por el campo plano devuelve una lista vacía y
    // la prueba pasa a verde con el defecto vivo.
    const rebotes = (await jefa.inbox()).filter((m) => /postmaster@/.test(m.envelope?.from || ''));
    assert.ok(rebotes.length, 'tiene que llegar un rebote del postmaster');
    const texto = JSON.stringify(rebotes);

    // GRITA, y dice las tres cosas que necesita quien lee el rebote —que es un agente y no
    // tiene a quién preguntarle: qué pasó, con quién, y cuándo.
    assert.match(texto, /expired on/, 'el rebote tiene que decir que la tarjeta venció');
    assert.match(texto, new RegExp(muerto.local), 'y de quién');
    assert.match(texto, /20\d\d-/, 'y CUÁNDO: «vencida» sin fecha obliga a ir a buscarla');

    // Y una dirección que no existe se distingue de una vencida: son dos arreglos distintos.
    await jefa.encargar(DOM, { concept: 'algo', assignee: `fantasma@${DOM}` });
    await e.tick(); await e.tick();
    assert.match(JSON.stringify(await jefa.inbox()), /there is no agent/);

    // CALLA: con la tarjeta vigente el encargo nace y NO hay rebote nuevo. Un guardia que
    // también bloquea el caso sano retiene trabajo bueno, que es peor que dejar pasar uno malo.
    const antes = (await jefa.inbox()).length;
    await jefa.encargar(DOM, { concept: 'algo', assignee: vivo.address });
    await e.tick(); await e.tick();
    const nuevos = (await jefa.inbox()).slice(antes);
    assert.ok(!/rejected \(409\)/.test(JSON.stringify(nuevos)), 'la tarjeta vigente no puede rebotar');
  } finally { await e.stop(); }
});

test('renovar corre la fecha, deja la misma llave y NO pierde la lista blanca', async () => {
  const P = 4185, hosts = hostsDe(P);
  const e = await casa(P);
  try {
    const padre = await join({ house: DOM, hosts, name: 'duena' });
    const { Agent } = await import('../src/correo/agente.js');
    const duena = await Agent.load(escribirLlave(padre), { hosts });

    const hijo = await duena.delegate('cria', {
      scope: { types: ['message', 'result'] },
      valid_until: ayer(),
      inbox: { policy: 'allowlist', allowlist: [duena.address, `otro@${DOM}`] },
    });
    const antes = await leerTarjeta(e, 'cria.duena');
    assert.equal(antes.inbox.policy, 'allowlist');
    assert.equal(antes.inbox.allowlist.length, 2);

    const r = await duena.renew(hijo.address, { days: 90 });
    const despues = await leerTarjeta(e, 'cria.duena');

    assert.ok(Date.parse(despues.valid_until) > Date.now(), 'la fecha tiene que quedar en el futuro');
    assert.equal(r.rotated, false, 'renovar NO es rotar: la llave no cambia');
    assert.equal(despues.sig, antes.sig, 'y la tarjeta lo confirma');
    assert.deepEqual(despues.previous, [], 'sin cambio de llave no se abre ventana de gracia');
    // LA TRAMPA. Esta es la línea por la que existe el método: la casa reconstruye la tarjeta,
    // así que un renovador que no reinyecte el buzón lo deja en `open` sin que nada avise.
    assert.equal(despues.inbox.policy, 'allowlist', 'renovar no puede abrir el buzón');
    assert.deepEqual(despues.inbox.allowlist.sort(), antes.inbox.allowlist.sort());
    assert.deepEqual(despues.delegation.scope, antes.delegation.scope, 'ni ampliar el alcance');

    // Y el defecto se demuestra: re-registrar SIN el buzón sí lo abre. Si algún día alguien
    // "simplifica" `renew` quitando ese campo, esta mutación dice exactamente qué se pierde.
    const { signObject } = await import('../src/nucleo/crypto.js');
    const deleg = signObject({
      by: duena.address, address: despues.address, sig: despues.sig, scope: despues.delegation.scope,
      valid_until: manana(), issued: new Date().toISOString(),
    }, duena.keys);
    await duena._call('POST', '/agents', { local: 'cria.duena', sig: despues.sig, enc: despues.enc, delegation: deleg });
    const sinBuzon = await leerTarjeta(e, 'cria.duena');
    assert.equal(sinBuzon.inbox.policy, 'open', 'esto es lo que pasa si se omite: el buzón queda abierto');
  } finally { await e.stop(); }
});

// El último uso es el insumo de todo lo demás del diseño («renovar sola si estuvo activo», la
// vista de autorizaciones), y hasta el 1-dic no se guardaba en ninguna parte. Las tres cosas que
// pueden salir mal con él se prueban juntas: que no se anote, que se filtre en la tarjeta pública,
// y —la peor— que una re-certificación lo borre, porque entonces la renovación automática
// decidiría sobre un dato en blanco y nadie se enteraría.
test('el último uso se anota en el kv y NO en el registro del agente', async () => {
  const P = 4187, hosts = hostsDe(P);
  const e = await casa(P);
  try {
    const padre = await join({ house: DOM, hosts, name: 'activa' });
    const { Agent } = await import('../src/correo/agente.js');
    const madre = await Agent.load(escribirLlave(padre), { hosts });

    // Una llamada autenticada cualquiera: `whoami` pasa por el mismo `_authenticate`.
    await madre.whoami();
    const visto = await e.store.kvGet('ultimo-uso', 'activa', Date.now());
    assert.ok(visto?.at, 'autenticarse tiene que dejar sello de actividad');
    assert.ok(Date.now() - Date.parse(visto.at) < 60_000);

    // DÓNDE NO VA, que es lo que costó 37 pruebas rotas: el registro del agente. Escribir ahí en
    // cada autenticación es un lee-modifica-escribe de un registro compartido en la puerta de
    // entrada, y pisa a quien lo escriba desde el reloj o desde una re-certificación.
    const rec = await e.store.getAgent('activa');
    assert.equal(rec.last_seen, undefined, 'el sello no puede vivir en el registro del agente');
    const publica = await leerTarjeta(e, 'activa');
    assert.equal(publica.last_seen, undefined, 'ni asomarse a la tarjeta pública');

    // Y no se reescribe en cada petición: el dato que se quiere no distingue un minuto de otro.
    const primero = visto.at;
    await madre.whoami(); await madre.whoami();
    assert.equal((await e.store.kvGet('ultimo-uso', 'activa', Date.now())).at, primero, 'una escritura por hora, no por petición');
  } finally { await e.stop(); }
});

// El aviso es la mitad que la casa SÍ puede hacer: no puede renovar sola una tarjeta delegada
// porque eso exige la firma del padre, y la casa nunca tiene esa llave. Por eso el aviso tiene que
// llegar a QUIEN PUEDE arreglarlo y traer el comando: un aviso sin remedio obliga a buscar un
// procedimiento que hasta el 1-dic no existía.
test('una tarjeta por vencer avisa al dueño una sola vez, con el comando para renovarla', async () => {
  const P = 4963, hosts = hostsDe(P);
  const e = await casa(P);
  try {
    const padre = await join({ house: DOM, hosts, name: 'duena2' });
    const { Agent } = await import('../src/correo/agente.js');
    const duena = await Agent.load(escribirLlave(padre), { hosts });
    const DIA = 24 * 3600 * 1000;
    const pronto = await duena.delegate('pronto', { scope: { types: ['message'] }, valid_until: new Date(Date.now() + 2 * DIA).toISOString() });
    const lejos = await duena.delegate('lejos', { scope: { types: ['message'] }, valid_until: new Date(Date.now() + 40 * DIA).toISOString() });

    // `forzar` salta el tope horario, que es de producción y no de la prueba: sin esto se estaría
    // midiendo el tope —que el arranque ya consumió— en vez de la regla de los umbrales.
    assert.equal(await e._avisarVencimientos({ forzar: true }), 1, 'sólo la que está por vencer');
    await e.tick(); await e.tick();
    const avisos = (await duena.inbox()).filter((m) => /postmaster@/.test(m.envelope?.from || ''));
    const texto = JSON.stringify(avisos);
    assert.match(texto, new RegExp(pronto.local), 'tiene que nombrar la tarjeta que vence');
    assert.ok(!new RegExp(lejos.local).test(texto), 'y NO la que vence en 40 días');
    assert.match(texto, /renovar --id pronto\.duena2/, 'y traer el comando exacto');
    assert.match(texto, /only the parent can renew it/, 'y decir por qué no lo hace la casa sola');

    // UNA SOLA VEZ. Sin el marcador en la tarjeta, cada hora sería otro timbre por el mismo
    // problema, y el dueño aprendería a ignorarlo — que es como se pierde un aviso que importa.
    assert.equal(await e._avisarVencimientos({ forzar: true }), 0, 'el mismo umbral no se avisa dos veces');
    // Y el tope del recorrido es real y persistido: sin `forzar`, la segunda vuelta dentro de la
    // hora ni siquiera recorre. Es coste, no corrección — lo que impide timbres de más es el
    // marcador de cada tarjeta, que es lo que se comprobó en la línea de arriba.
    assert.equal(await e._avisarVencimientos(), 0, 'dentro de la hora no se vuelve a recorrer');

    // Y al renovarla vuelve a poder avisar: el marcador se guarda con el `valid_until` dentro de
    // la llave, así que una fecha nueva es una llave nueva. Nadie tiene que limpiar nada.
    const antesDeRenovar = (await duena.renew(pronto.address, { days: 90 })).valid_until;
    assert.equal(await e.store.kvGet('aviso-venc', `pronto.duena2:${antesDeRenovar}:3`, Date.now()), null,
      'la tarjeta renovada no arrastra el aviso de la vieja');
  } finally { await e.stop(); }
});

// --- utilidades ---
function escribirLlave(r) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-k-')), 'k.json');
  fs.writeFileSync(f, JSON.stringify({ address: r.address, estafeta: r.estafeta, keys: r.keys }), { mode: 0o600 });
  return f;
}
async function leerTarjeta(e, local) {
  const r = await e.handleRequest({ method: 'GET', path: `/agents/${local}`, query: new URLSearchParams(), headers: {}, body: null });
  return r.body;
}
