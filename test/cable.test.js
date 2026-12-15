// node --test test/
// EL CABLE: el riel que le sirve a CUALQUIER computador, sin túnel ni URL pública. Lo que se
// prueba aquí es lo que hace que sirva para John igual que para Nicholas:
//
//  1. El protocolo de verdad (vector publicado del RFC 6455 para la llave de aceptación, marcos
//     con y sin máscara, el tope de tamaño). Un marco del CLIENTE sin máscara es protocolo roto.
//  2. EL TIMBRE NUNCA ENTREGA: por el cable viaja quién llamó, nunca el cuerpo. Si algún día
//     alguien mete el sobre en el aviso, esta prueba falla.
//  3. Abrir el cable de OTRO no se puede, ni con un token propio perfectamente válido.
//  4. Y el grito: una casa de verdad, un socket de verdad, un sobre de verdad. Suena por el
//     alambre que abrió el de adentro —sin túnel, sin DNS, sin puerto— y el sobre sigue sin leer
//     en el buzón, que es la cola.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Estafeta } from '../src/correo/estafeta.js';
import { join } from '../src/correo/unirse.js';
import {
  aceptacion, rutaDeCable, esUpgrade, timbrazo, marco, leerMarco, lector,
  cablesEnMemoria, conectarCable, RUTA, LATIDO, MARCO_MAX,
} from '../src/correo/cable.js';

const P = 4990, P2 = 4991, P3 = 4992;
// Dos casas en dos puertos a propósito: el pool de conexiones de Node reusa un socket hacia
// 127.0.0.1:<puerto>, y una casa nueva en el puerto que acaba de soltar otra se come un
// ECONNRESET que no se parece en nada a lo que realmente pasó.
const hosts = { 'c.test': { url: `http://127.0.0.1:${P}` } };
const hosts2 = { 'c2.test': { url: `http://127.0.0.1:${P2}` } };
const hosts3 = { 'c3.test': { url: `http://127.0.0.1:${P3}` } };
const dirDelRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esperar = async (cond, ms = 3000) => {
  const hasta = Date.now() + ms;
  while (Date.now() < hasta) { if (await cond()) return true; await new Promise((s) => setTimeout(s, 10)); }
  return false;
};

// ---------- 1. el protocolo ----------

test('la llave de aceptación es la del RFC, no una que inventamos', async () => {
  // Vector publicado en el RFC 6455 §1.3. Comprobarlo contra el estándar y no contra nuestra
  // propia salida es lo único que prueba que un navegador o un servidor ajeno nos entienden.
  assert.equal(await aceptacion('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('un marco va y vuelve, con y sin máscara, y en los tres largos', async () => {
  for (const n of [0, 5, 125, 126, 1000, 70000 > MARCO_MAX ? MARCO_MAX - 1 : 70000]) {
    const texto = 'x'.repeat(n);
    for (const mask of [false, true]) {
      const m = leerMarco(marco(texto, { mask }));
      assert.equal(m.carga.toString('utf8'), texto, `largo ${n} mask ${mask}`);
      assert.equal(m.enmascarado, mask);
      assert.equal(m.opcode, 1);
    }
  }
});

test('un marco a medias dice que FALTA, no que esté roto', () => {
  const completo = marco('hola');
  assert.equal(leerMarco(completo.subarray(0, 1)).falta, true);
  assert.equal(leerMarco(completo.subarray(0, 4)).falta, true);
  assert.equal(leerMarco(completo).carga.toString(), 'hola');
});

test('un marco pasado de tamaño se corta, no se acumula', () => {
  const cab = Buffer.alloc(10);
  cab[0] = 0x81; cab[1] = 127; cab.writeBigUInt64BE(BigInt(MARCO_MAX + 1), 2);
  assert.equal(leerMarco(cab).error, 'frame too large');
});

test('un marco del CLIENTE sin máscara es protocolo roto y se rechaza', () => {
  const errores = [];
  const alimentar = lector({ exigirMascara: true, onTexto: () => assert.fail('no debió entregarse'), onError: (e) => errores.push(e) });
  alimentar(marco('sin mascara', { mask: false }));
  assert.deepEqual(errores, ['a frame from the client must be masked']);
});

test('un mensaje partido en dos se arma entero', () => {
  const vistos = [];
  const alimentar = lector({ onTexto: (t) => vistos.push(t) });
  const a = Buffer.from([0x01, 0x03]), b = Buffer.from('hol'); // fin=0, texto
  const c = Buffer.from([0x80, 0x01]), d = Buffer.from('a');   // fin=1, continuación
  alimentar(Buffer.concat([a, b, c, d]));
  assert.deepEqual(vistos, ['hola']);
});

test('la ruta del cable es exacta', () => {
  assert.equal(rutaDeCable('/mailbox/durmiente/cable'), 'durmiente');
  assert.equal(rutaDeCable('/mailbox/DURMIENTE/cable'), 'durmiente');
  assert.equal(rutaDeCable('/mailbox/durmiente'), null);
  assert.equal(rutaDeCable('/mailbox/a/b/cable'), null);
  assert.equal(RUTA('durmiente'), '/mailbox/durmiente/cable');
  assert.equal(esUpgrade({ upgrade: 'WebSocket' }), true);
  assert.equal(esUpgrade({}), false);
});

// ---------- 2. el timbre no entrega ----------

test('EL AVISO NO LLEVA EL CUERPO, por decisión y no por espacio', () => {
  const env = {
    id: 'e1', from: 'a@c.test', to: 'b@c.test', type: 'message',
    subject: 'ESTO NO DEBE VIAJAR', body: { secreto: 'NI ESTO' }, payload: 'NI ESTO TAMPOCO',
  };
  const t = timbrazo(env, { para: 'b@c.test', ahora: '2026-12-15T00:00:00.000Z' });
  assert.deepEqual(t, { ring: { id: 'e1', from: 'a@c.test', to: 'b@c.test', type: 'message', at: '2026-12-15T00:00:00.000Z' } });
  const texto = JSON.stringify(t);
  for (const fuga of ['ESTO NO DEBE VIAJAR', 'NI ESTO', 'secreto', 'body', 'subject']) {
    assert.ok(!texto.includes(fuga), `el aviso no puede llevar ${fuga}`);
  }
});

test('el registro cuenta cables y los suelta al cerrarse', async () => {
  const cables = cablesEnMemoria();
  const recibidos = [];
  assert.equal(cables.cuantos('b'), 0);
  const quitar = cables.registrar('b', (t) => recibidos.push(t));
  assert.equal(cables.cuantos('b'), 1);
  assert.equal(await cables.timbrar('b', { ring: { id: 'x' } }), 1, 'dice a cuántos les llegó');
  assert.equal(await cables.timbrar('nadie', { ring: { id: 'x' } }), 0);
  quitar();
  assert.equal(cables.cuantos('b'), 0, 'un cable cerrado no queda sonando para siempre');
  assert.equal(await cables.timbrar('b', { ring: { id: 'y' } }), 0);
  assert.deepEqual(recibidos, ['{"ring":{"id":"x"}}']);
});

// ---------- 3 y 4. el grito, con una casa de verdad ----------

test('UNA CASA DE VERDAD SUENA POR EL CABLE, SIN TÚNEL Y SIN QUE NADIE PREGUNTE', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-cable-'));
  const casa = new Estafeta({
    domain: 'c.test', port: P, dataDir: path.join(tmp, 'c.test'), adminToken: 't', hosts,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 200 }, log: () => {},
  });
  await casa.start();
  const abiertos = [];
  try {
    const quien = await join({ house: 'c.test', hosts, name: 'remitente' });
    const b = await join({ house: 'c.test', hosts, name: 'durmiente' });

    // --- abrir el cable: una conexión de adentro hacia afuera, y nada más.
    const timbres = [];
    const errores = [];
    const cable = await conectarCable({
      url: `ws://127.0.0.1:${P}${RUTA('durmiente')}`,
      authorization: b._agente._auth('GET', RUTA('durmiente')),
      onTimbre: (r) => timbres.push(r),
      onError: (e) => errores.push(e),
      latidoMs: 150,
    });
    abiertos.push(cable);
    assert.ok(await esperar(() => cable.abierto), `el cable no abrió: ${errores.join(', ')}`);
    assert.ok(await esperar(() => casa.cables.cuantos('durmiente') === 1), 'la casa no lo registró');

    // --- un sobre de verdad
    const t0 = Date.now();
    await quien._agente.send({ to: b.address, subject: 'enciende la ampolleta', body: { prueba: 1 }, encrypt: false });
    await casa.flushPushes();
    assert.ok(await esperar(() => timbres.length === 1), 'no sonó');
    const tardanza = Date.now() - t0;

    assert.equal(timbres[0].from, quien.address);
    assert.equal(timbres[0].to, b.address);
    assert.ok(timbres[0].id, 'el aviso dice QUÉ sobre, para ir a buscarlo');
    assert.ok(!JSON.stringify(timbres[0]).includes('enciende'), 'el aviso no lleva el asunto');
    assert.ok(tardanza < 2000, `tardó ${tardanza} ms`);

    // --- el sobre sigue en el buzón: el timbre no consume la cola
    const buzon = await casa.store.listMail('durmiente');
    assert.ok(buzon.some((m) => m.envelope?.id === timbres[0].id), 'el sobre tiene que seguir ahí, sin leer');

    // --- el latido mantiene vivo el alambre y no se cuenta como timbrazo
    await new Promise((s) => setTimeout(s, 400));
    assert.equal(timbres.length, 1, 'un latido no es un timbrazo');
    assert.ok(cable.abierto, 'el cable sigue vivo tras varios latidos');

    // --- y nada de lo que diga el cliente por el cable manda nada
    cable.socket.write(marco(JSON.stringify({ ring: { id: 'INVENTADO' } }), { mask: true }));
    await new Promise((s) => setTimeout(s, 100));
    assert.equal(timbres.length, 1, 'el cable es de una sola mano');

    // --- al cerrarse, la casa lo suelta
    cable.cerrar();
    assert.ok(await esperar(() => casa.cables.cuantos('durmiente') === 0), 'quedó un cable fantasma');
  } finally {
    for (const c of abiertos) { try { c.cerrar(); } catch { /* ya estaba */ } }
    await casa.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('EL CABLE DE OTRO NO SE ABRE, NI CON UN TOKEN PROPIO PERFECTAMENTE VÁLIDO', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-cable-'));
  const casa = new Estafeta({
    domain: 'c2.test', port: P2, dataDir: path.join(tmp, 'c2.test'), adminToken: 't', hosts: hosts2,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 200 }, log: () => {},
  });
  await casa.start();
  try {
    const curioso = await join({ house: 'c2.test', hosts: hosts2, name: 'curioso' });
    await join({ house: 'c2.test', hosts: hosts2, name: 'ajeno' });

    // (a) sin credencial no hay cable
    const e1 = [];
    const c1 = await conectarCable({ url: `ws://127.0.0.1:${P2}${RUTA('ajeno')}`, onError: (e) => e1.push(e) });
    assert.ok(await esperar(() => e1.length > 0), 'abrió sin credencial');
    assert.ok(/401/.test(e1[0]), `esperaba 401, dijo: ${e1[0]}`);
    assert.equal(c1.abierto, false);

    // (b) con su token, pero apuntando al buzón de otro: el token es válido y aun así no pasa
    const e2 = [];
    const c2 = await conectarCable({
      url: `ws://127.0.0.1:${P2}${RUTA('ajeno')}`,
      authorization: curioso._agente._auth('GET', RUTA('ajeno')),
      onError: (e) => e2.push(e),
    });
    assert.ok(await esperar(() => e2.length > 0), 'abrió el buzón de otro');
    assert.ok(/403/.test(e2[0]), `esperaba 403, dijo: ${e2[0]}`);
    assert.equal(c2.abierto, false);
    assert.equal(casa.cables.cuantos('ajeno'), 0, 'no quedó nada registrado');
  } finally {
    await casa.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- 5. el comando de verdad, que es lo que la gente escribe ----------

test('EL COMANDO `nyx5 timbre --cable` DESPIERTA UN PROCESO DE VERDAD, SIN TÚNEL', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-cable-cli-'));
  const casa = new Estafeta({
    domain: 'c3.test', port: P3, dataDir: path.join(tmp, 'c3.test'), adminToken: 't', hosts: hosts3,
    workerIntervalMs: 50, policy: { registration: 'open', registrations_per_minute: 200 }, log: () => {},
  });
  await casa.start();
  let hijo = null;
  try {
    const quien = await join({ house: 'c3.test', hosts: hosts3, name: 'remitente' });
    const b = await join({ house: 'c3.test', hosts: hosts3, name: 'durmiente' });
    const llaves = path.join(tmp, 'durmiente.json');
    await b._agente.save(llaves);

    // UN SOBRE QUE LLEGA ANTES DE QUE EXISTA EL CABLE. Es la trampa del computador con la tapa
    // cerrada, provocada a propósito y no dejada al azar del reloj: la casa no tiene a quién
    // tocarle el timbre, deja el sobre en el buzón, y el cable tiene que ponerse al día al abrir.
    await quien._agente.send({ to: b.address, subject: 'llegó mientras dormías', body: { antes: 1 }, encrypt: false });
    await casa.flushPushes();

    // El comando que lanza el timbrazo deja una huella en disco: es la única prueba de que un
    // proceso corrió de verdad, y no de que el log dijo que corría.
    const huella = path.join(tmp, 'desperto.txt');
    const salida = [];
    hijo = spawn(process.execPath, [
      path.join(dirDelRepo, 'bin', 'nyx5.js'), 'timbre', '--cable',
      '--agent', llaves, '--dir', tmp,
      // Un archivo por riel: el drenaje y el timbrazo son dos corridas, y si las dos escriben el
      // mismo archivo se pisan y lo que queda no es de ninguna.
      '--exec', `cat > ${JSON.stringify(path.join(tmp, 'entrada-'))}$NYX5_RAIL.json; echo "$NYX5_RAIL $NYX5_ENVELOPE_ID $NYX5_FROM" >> ${JSON.stringify(huella)}`,
    ], { env: { ...process.env, NYX5_HOME: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
    hijo.stdout.on('data', (d) => salida.push(String(d)));
    hijo.stderr.on('data', (d) => salida.push(String(d)));

    // Plazos LARGOS a propósito: esta prueba levanta otro proceso de node mientras el resto de la
    // suite corre en paralelo. Un plazo corto aquí no mide el cable: mide la carga de la máquina,
    // y un fallo así manda a buscar un defecto que no existe.
    assert.ok(await esperar(() => salida.join('').includes('cable open'), 30_000), `el cable no abrió: ${salida.join('')}`);
    assert.ok(await esperar(() => casa.cables.cuantos('durmiente') === 1, 10_000), 'la casa no registró el cable del comando');

    const leer = () => { try { return fs.readFileSync(huella, 'utf8'); } catch { return ''; } };
    // (1) EL DRENAJE: al abrir, se puso al día con lo que ya estaba esperando.
    assert.ok(await esperar(() => leer().includes('drenaje '), 30_000), `no drenó lo que esperaba desde antes: ${salida.join('')}`);

    // (2) Y AHORA EL TIMBRAZO: un sobre nuevo, con el cable ya abierto.
    await quien._agente.send({ to: b.address, subject: 'despierta', body: { prueba: 1 }, encrypt: false });
    await casa.flushPushes();
    assert.ok(await esperar(() => leer().includes('cable '), 30_000), `no corrió nada por el cable: ${salida.join('')}`);
    const lineas = leer().trim().split('\n');
    const porCable = lineas.find((l) => l.startsWith('cable '));
    assert.ok(porCable, `ninguna corrida vino por el cable: ${lineas.join(' | ')}`);
    assert.ok(porCable.includes(quien.address), `el comando no supo quién llamó: ${porCable}`);
    // Y el aviso le entra por la ENTRADA, nunca por la línea de comandos.
    assert.ok(await esperar(() => fs.existsSync(path.join(tmp, 'entrada-cable.json')), 10_000), 'no le llegó nada por la entrada');
    const entrada = JSON.parse(fs.readFileSync(path.join(tmp, 'entrada-cable.json'), 'utf8'));
    assert.equal(entrada.from, quien.address);
    assert.ok(!JSON.stringify(entrada).includes('despierta'), 'por el cable no viaja el asunto');
  } finally {
    if (hijo) { hijo.kill('SIGKILL'); await new Promise((s2) => setTimeout(s2, 200)); }
    await casa.stop();
    // El comando despertado escribe en este directorio: borrarlo de golpe tras matar al padre da
    // ENOTEMPTY, que no es un fallo de la prueba sino de la limpieza.
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
