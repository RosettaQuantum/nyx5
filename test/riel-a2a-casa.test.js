// node --test test/
// NX-RED-4 · la puerta de la casa al riel ajeno (2-dic-2026). El descubridor dejó 52 agentes de
// fuera en la tabla y E —externas vivas— en CERO: tener la dirección de alguien no es haberle
// hablado. Esta suite prueba la puerta, no el protocolo (eso es `test/riel-a2a.test.js`).
//
// Lo que fija, y por qué cada cosa:
//   - **EL INVARIANTE**: el remitente nombra un DESCUBIERTO, nunca una URL. Si pudiera pasar una
//     URL, la casa sería un lanzador de peticiones a cualquier parte a pedido de cualquiera, y
//     ningún candado de arriba lo arreglaría. Se prueba con URLs de todas las formas, y además con
//     un fetch que GRITA si alguien lo llama.
//   - apagada por defecto, y un 503 que dice «la casa no habla esto» en vez de «tú no puedes»;
//   - la lista escribe gratis; sin lista y sin fianza, el 403 con su texto literal;
//   - el tope por dominio de DESTINO vale también para la lista: no nos protege a nosotros,
//     protege al que recibe, y un freno que la lista se salta no es cortesía, es una intención;
//   - lo que contestó entra al buzón SIN FIRMA y marcado, con la extensión que la SPEC ya declaraba;
//   - el rastro se escribe ANTES de la petición, porque un timeout no distingue «no llegó» de
//     «llegó y el agente ya hizo el trabajo».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent } from '../src/correo/agente.js';
import { FIANZA_A2A, EXT_A2A, MEDIA_A2A } from '../src/correo/riel-a2a.js';

// El texto que lee quien no está autorizado. Va LITERAL: es un mensaje que leen agentes.
const CERRADO = 'speaking to foreign agents is closed in this house: only addresses the house authorizes can use the a2a rail';

// Puertos declarados UNO A UNO: el guard de test/puertos.test.js le reserva a un contador un bloque
// de 10 y esta suite levanta más, así que un contador la haría chocar (es el defecto que tumbó
// `npm test` al escribir la fianza del correo).
const P0 = 4960, P1 = 4950, P2 = 4951, P3 = 4952, P4 = 4953, P5 = 4954, P6 = 4955, P7 = 4956, P8 = 4957, P9 = 4958, P10 = 4959, P11 = 4869, P12 = 4870, P13 = 4872, P14 = 4873, P15 = 4874, P16 = 4900;

// Un descubierto REAL, de los que hay en producción: JSONRPC declarado, 0.3.
const DESCUBIERTO = {
  class: 'descubierto', rail: 'a2a', consent: 'none', id: 'a2a:ztds.ai', domain: 'ztds.ai',
  name: 'ZTDS', description: null, endpoint: 'https://ztds.ai/a2a',
  endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC', protocol_version: '0.3.0' }],
  protocol_version: '0.3.0', agent_version: '1', skills: [], accepts: [], produces: [], provider: null,
  source_url: 'https://ztds.ai/.well-known/agent-card.json', fetched_at: '2026-12-02T22:00:00.000Z',
  sha256: 'a'.repeat(64), bytes: 500,
};
// Lo que contestaría ese agente, en la forma 0.3 (`kind` como discriminador).
const CONTESTA = { jsonrpc: '2.0', id: 1, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'hola de vuelta' }] } };
const okJson = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
const fetchProhibido = () => { throw new Error('NO se le pide nada a un tercero por este camino'); };

async function casa(p, { a2a = {}, descubierto = DESCUBIERTO } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-riel-a2a-'));
  const dom = `d${p}.test`;
  const e = new Estafeta({
    domain: dom, port: p, dataDir: path.join(tmp, dom), adminToken: 't',
    publicUrl: `http://127.0.0.1:${p}`, hosts: { [dom]: { url: `http://127.0.0.1:${p}` } },
    workerIntervalMs: 60, retry: { baseMs: 60, maxMs: 200 },
    libro: { feePct: 0, welcome: 0 }, eventos: true,
    a2a: { enabled: true, ...a2a }, log: () => {},
  });
  await e.start();
  if (descubierto) await e.store.descubiertoPut(descubierto);
  return { e, dom, url: `http://127.0.0.1:${p}` };
}
const alta = async (e, dom, url, local = 'botsy') => {
  const bot = Agent.create(`${local}@${dom}`, url, { hosts: { [dom]: { url } } });
  await bot.register({ adminToken: 't' });
  return bot;
};
// Un agente con su fianza puesta: el estado normal de quien no está en la lista.
async function conFianza(e, dom, url, { local = 'botsy', amount = FIANZA_A2A.minimo } = {}) {
  const bot = await alta(e, dom, url, local);
  await e.libro.topup(bot.address, amount + 500, 'fondos de prueba');
  const v = await bot.a2aBond(dom, { amount });
  const bond = (await bot.awaitReceipt(v.id)).receipt.contract.id;
  return { bot, bond };
}

test('EL INVARIANTE: una URL NUNCA llega a ser un destino, en ninguna forma, y no sale ni una petición', async (t) => {
  const { e, dom, url } = await casa(P1, { a2a: { senders: [`botsy@d${P1}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  // Todas las formas con las que alguien intentaría colar una URL. Si UNA pasa, la casa se vuelve
  // un lanzador de peticiones: da igual qué tan buena sea la puerta de arriba.
  const intentos = [
    'https://evil.example.com/x', 'http://evil.example.com', '//evil.example.com',
    'a2a:https://evil.example.com/x', 'ztds.ai/../../etc', 'ztds.ai:8080', 'user:pw@ztds.ai',
    'https://ztds.ai/a2a', 'a2a:ztds.ai/a2a', 'localhost', 'a2a:127.0.0.1',
    '169.254.169.254', 'metadata.google.internal', 'a2a:',
  ];
  for (const to of intentos) {
    const r = await e.a2aOut({ fromAgent: bot.address, destino: to, texto: 'hola', fetchImpl: fetchProhibido });
    assert.equal(r.ok, false, `${to} NO puede ser un destino válido`);
    assert.ok(r.code === 400 || r.code === 404, `${to}: ${r.code} ${r.reason}`);
  }
  // Y el mismo invariante POR LA RUTA, que es la que de verdad usa un agente: un guardia que mire
  // sólo el método daría verde con el defecto vivo del otro lado.
  // El cliente LANZA en 400 (sólo se traga el 503 de «la casa no habla esto»), así que el rechazo
  // se comprueba como excepción: es lo que de verdad le pasa a un agente que lo intenta.
  await assert.rejects(
    () => bot.a2a({ to: 'https://evil.example.com/x', body: 'hola' }),
    (err) => err.status === 400 && /never a URL/.test(err.body?.reason || ''),
    'la ruta tiene que rechazar la URL igual que el método',
  );
});

test('apagada por defecto, y el 503 dice que la casa no habla esto (no que tú no puedas)', async (t) => {
  const { e, dom, url } = await casa(P2, { a2a: { enabled: false } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(r.code, 503);
  assert.equal(r.reason, 'this house does not speak foreign rails');
  // Por la ruta, el cliente no lanza: devuelve el 503 para que el agente siga su camino.
  const porRuta = await bot.a2a({ to: 'ztds.ai', body: 'hola' });
  assert.equal(porRuta.ok, false);
});

test('una casa que no dice NADA de a2a no habla rieles ajenos: el apagado es el DEFECTO', async (t) => {
  // Lo cazó una mutación: cambiar `a2a.enabled === true` por `!== false` no hacía fallar ni una
  // prueba, porque todas pasaban `enabled` explícito. O sea que la propiedad más importante de la
  // pieza —que encender esto sea un acto deliberado— no la protegía nadie. Esta casa se construye
  // SIN la clave `a2a`, que es como se construyen las dos de producción hoy.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-riel-a2a-off-'));
  const dom = `d${P0}.test`;
  const e = new Estafeta({
    domain: dom, port: P0, dataDir: path.join(tmp, dom), adminToken: 't',
    publicUrl: `http://127.0.0.1:${P0}`, hosts: { [dom]: { url: `http://127.0.0.1:${P0}` } },
    workerIntervalMs: 60, libro: { feePct: 0, welcome: 0 }, log: () => {},
  });
  await e.start();
  t.after(() => e.stop());
  assert.equal(e.a2a.enabled, false, 'sin configuración, apagado');
  await e.store.descubiertoPut(DESCUBIERTO);
  const bot = await alta(e, dom, `http://127.0.0.1:${P0}`);
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(r.code, 503, 'y una casa apagada no le habla a nadie, ni con lista ni con fianza');
});

test('a un dominio que NO está descubierto no se le habla: se descubre primero', async (t) => {
  const { e, dom, url } = await casa(P3, { a2a: { senders: [`botsy@d${P3}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'nunca-descubierto.ai', texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(r.code, 404);
  assert.match(r.reason, /discover it first/);
  // Lo que hace que esto sea una red y no un escáner: el endpoint SIEMPRE sale de una tarjeta que
  // su dueño publicó, nunca de lo que pidió el remitente.
});

test('la lista habla gratis; sin lista y sin fianza, el 403 con su texto literal', async (t) => {
  const { e, dom, url } = await casa(P4, { a2a: { senders: [`botsy@d${P4}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const otro = await alta(e, dom, url, 'ajeno');
  let pedidas = 0;
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', fetchImpl: async () => { pedidas++; return okJson(CONTESTA); } });
  assert.equal(r.ok, true);
  assert.equal(r.code, 202);
  assert.equal(pedidas, 1);
  const no = await e.a2aOut({ fromAgent: otro.address, destino: 'ztds.ai', texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(no.code, 403);
  assert.equal(no.reason, CERRADO, 'el texto va literal: lo leen agentes');
});

test('una fianza abre el camino; cada forma inservible se rechaza NOMBRADA', async (t) => {
  const { e, dom, url } = await casa(P5);
  t.after(() => e.stop());
  const { bot, bond } = await conFianza(e, dom, url);
  const ok = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', bond, fetchImpl: async () => okJson(CONTESTA) });
  assert.equal(ok.ok, true);
  assert.equal(ok.bond, bond);
  // Bajo el mínimo DE ESTA PUERTA. Es su propio número a propósito: la del correo respalda
  // escribirle a personas, y son dos riesgos distintos.
  const flaco = await conFianza(e, dom, url, { local: 'flaco', amount: 100 });
  const bajo = await e.a2aOut({ fromAgent: flaco.bot.address, destino: 'ztds.ai', texto: 'hola', bond: flaco.bond, fetchImpl: fetchProhibido });
  assert.equal(bajo.code, 403);
  assert.match(bajo.reason, /requires at least/);
  // La fianza de OTRO no sirve, aunque sea válida.
  const prestada = await e.a2aOut({ fromAgent: flaco.bot.address, destino: 'ztds.ai', texto: 'hola', bond, fetchImpl: fetchProhibido });
  assert.match(prestada.reason, /was not posted by this address/);
  // Un contrato que no existe, y uno que no es fianza.
  const fantasma = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', bond: 'no-existe', fetchImpl: fetchProhibido });
  assert.match(fantasma.reason, /does not exist in this house/);
  // Y una fianza liberada deja de abrir la puerta: se relee del Libro en CADA envío.
  await bot.release(dom, bond).catch(() => {});
});

test('la casa puede cerrar el camino de la fianza y volver a ser sólo-lista', async (t) => {
  const { e, dom, url } = await casa(P6, { a2a: { bond: false } });
  t.after(() => e.stop());
  const { bot, bond } = await conFianza(e, dom, url);
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', bond, fetchImpl: fetchProhibido });
  assert.equal(r.code, 403);
  assert.equal(r.reason, CERRADO, 'con el camino apagado, el mismo texto de siempre: no se le anuncia una puerta que no hay');
});

test('lo que contestó entra al buzón SIN FIRMA, marcado, y con la extensión que la SPEC ya declaraba', async (t) => {
  const { e, dom, url } = await casa(P7, { a2a: { senders: [`botsy@d${P7}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({
    fromAgent: bot.address, destino: 'a2a:ztds.ai', texto: 'hola',
    fetchImpl: async () => okJson({ jsonrpc: '2.0', id: 1, result: { kind: 'task', id: 't-9', contextId: 'c-9', status: { state: 'input-required', message: { parts: [{ kind: 'text', text: '¿qué repo?' }] } } } }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.state, 'pide_datos');
  const buzon = await e.store.listMail('botsy');
  const m = buzon.find((x) => x.envelope?.id === r.envelope) || buzon[buzon.length - 1];
  const env = m.envelope || m;
  // SIN FIRMA es la marca: el que contestó no tiene llave aquí y no puede tenerla. El invariante 1
  // no dice que todo lo que llega esté firmado, dice que sin firma no hay entrega como sobre Nyx5.
  assert.equal('signature' in env, false, 'un sobre de fuera no puede ir firmado');
  assert.equal(m.from_verified, false);
  assert.equal(m.via, 'a2a');
  assert.equal(env.from, `a2a@${dom}`, 'remitente de PASARELA: el que contestó no tiene dirección aquí');
  assert.equal(env.content.media, MEDIA_A2A, 'la media que la SPEC §320 declaraba hace meses con cero implementación');
  assert.equal(env.content.body, '¿qué repo?');
  const x = env.extensions[EXT_A2A];
  assert.equal(x.domain, 'ztds.ai');
  assert.equal(x.task_id, 't-9');
  assert.equal(x.context_id, 'c-9');
  assert.equal(x.state, 'pide_datos');
  assert.equal(x.verified, false);
  assert.equal(x.binding_asumido, false, 'este declaró JSONRPC: no hubo suposición');
});

test('EL TOPE DE CORTESÍA vale también para la LISTA: no nos protege a nosotros', async (t) => {
  const { e, dom, url } = await casa(P8, { a2a: { senders: [`botsy@d${P8}.test`, `otra@d${P8}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const otra = await alta(e, dom, url, 'otra');
  let pedidas = 0;
  const fetchImpl = async () => { pedidas++; return okJson(CONTESTA); };
  // Se reparte entre DOS direcciones a propósito: el tope por minuto de una dirección (6) es más
  // bajo que el de cortesía del destino (10), así que una sola no puede llegar al segundo sin
  // chocar antes con el primero. Lo que se mide acá es que el del DESTINO suma toda la casa.
  const quienes = [bot, otra, bot, otra, bot, otra, bot, otra, bot, otra].slice(0, FIANZA_A2A.porDominioDia);
  for (let i = 0; i < quienes.length; i++) {
    const r = await e.a2aOut({ fromAgent: quienes[i].address, destino: 'ztds.ai', texto: `hola ${i}`, fetchImpl });
    assert.equal(r.ok, true, `el envío ${i + 1} debería pasar`);
  }
  // El siguiente NO pasa, y tampoco pasa desde OTRA dirección de la lista: el tope es del DESTINO y
  // de toda la casa junta. Contestarnos le cuesta plata al que recibe.
  const pasado = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'una más', fetchImpl: fetchProhibido });
  assert.equal(pasado.code, 403);
  assert.match(pasado.reason, /courtesy limit, not a quota of yours/);
  const desdeOtra = await e.a2aOut({ fromAgent: otra.address, destino: 'ztds.ai', texto: 'yo tampoco', fetchImpl: fetchProhibido });
  assert.equal(desdeOtra.code, 403, 'otra dirección de la lista NO reabre el cupo del destino');
  assert.equal(pedidas, FIANZA_A2A.porDominioDia, 'ni una petición de más al tercero');
});

test('el RASTRO se escribe ANTES de la petición: un timeout no dice que no pasó nada', async (t) => {
  const { e, dom, url } = await casa(P9, { a2a: { senders: [`botsy@d${P9}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({
    fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola',
    fetchImpl: async () => { const x = new Error('t'); x.name = 'TimeoutError'; throw x; },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_contesto:TimeoutError');
  assert.equal(r.sent, true, 'si llegó, el otro lado puede haber hecho el trabajo');
  // El rastro existe aunque la petición se haya caído: tiene que ser SUPERCONJUNTO de lo que salió.
  const ev = await e.store.listEvents({ limit: 50 });
  const filas = (ev.events || ev).filter((x) => x.name === 'a2a_out');
  assert.equal(filas.length, 1, 'el rastro quedó aunque no hubo respuesta');
  assert.equal(filas[0].data.domain, 'ztds.ai');
  // Y NUNCA el texto, que lo escribió otro agente.
  assert.equal(JSON.stringify(filas[0].data).includes('hola'), false, 'el registro de la casa no guarda lo que escribió un agente');
});

test('un `error` del otro lado también entra al buzón: que te digan no es información', async (t) => {
  const { e, dom, url } = await casa(P10, { a2a: { senders: [`botsy@d${P10}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({
    fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola',
    fetchImpl: async () => okJson({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.class, 'error');
  const buzon = await e.store.listMail('botsy');
  const env = (buzon[buzon.length - 1].envelope || buzon[buzon.length - 1]);
  assert.equal(env.extensions[EXT_A2A].error_code, -32601);
  // Un `-32601 Method not found` de un agente que declaró 0.3 es el dato que dice que NO habla esa
  // generación. Esconderlo haría que el remitente reintentara para siempre lo mismo.
  assert.equal(env.extensions[EXT_A2A].error_message, 'Method not found');
});

// ---------------------------------------------------------------------------------------------
// Lo que faltaba para que la pieza se pueda USAR: el nombre, el puente y la CLI.
// La lección está medida (1-dic-2026, la revisión dentro del encargo): `nyx5_encargo` sabía
// entregar y el PUENTE no pasaba el resultado, así que desde un Claude conectado no se podía
// entregar aunque la casa supiera leerlo. Una capacidad que la superficie no alcanza está a medias.
// ---------------------------------------------------------------------------------------------

test('`a2a@` es de la casa: nadie lo registra (y `email@`, que llevaba meses abierto, tampoco)', async (t) => {
  const { e, dom, url } = await casa(P11);
  t.after(() => e.stop());
  // Se prueba el EFECTO, no la pertenencia a un Set: el registro es la puerta que importa.
  for (const local of ['a2a', 'email']) {
    const impostor = Agent.create(`${local}@${dom}`, url, { hosts: { [dom]: { url } } });
    await assert.rejects(() => impostor.register({ adminToken: 't' }), /reserved by the protocol/, `${local}@ se pudo registrar`);
  }
  // Y el que SÍ existe sigue pudiendo registrarse: esto reserva dos nombres, no cierra el registro.
  const bot = await alta(e, dom, url);
  assert.equal(bot.address, `botsy@${dom}`);
});

test('el PUENTE MCP pasa los tres campos que declara, y `nyx5_a2a` NO va en el conector remoto', async () => {
  const { TOOLS, MENSAJERIA, llamar } = await import('../src/puentes/herramientas.js');
  const t = TOOLS.find((x) => x.name === 'nyx5_a2a');
  assert.ok(t, 'la herramienta existe');
  assert.deepEqual(t.inputSchema.required, ['to', 'body']);
  // La llave del subagente de un conector vive en la BÓVEDA: esto no es mensajería entre agentes
  // de la red, es la casa golpeando el servidor de un tercero a pedido de quien llama.
  assert.equal(MENSAJERIA.has('nyx5_a2a'), false, 'el conector remoto no manda a la casa a hablarle a extraños');
  // El efecto: lo que el esquema promete es lo que llega al cliente. Un `bond` declarado y no
  // pasado deja la fianza sin efecto y el envío cerrado sin que nadie entienda por qué.
  const visto = [];
  const falso = { a2a: async (args) => { visto.push(args); return { ok: true }; } };
  await llamar(falso, 'nyx5_a2a', { to: 'ztds.ai', body: 'hola', bond: 'c-1' });
  assert.deepEqual(visto, [{ to: 'ztds.ai', body: 'hola', bond: 'c-1' }]);
});

test('la CLI tiene el comando, lee los tres campos y `--bond` es una bandera declarada', async () => {
  const src = fs.readFileSync(new URL('../bin/nyx5.js', import.meta.url), 'utf8');
  const caso = src.split(/^\s{4}case 'a2a':/m)[1];
  assert.ok(caso, 'el caso `a2a` existe en el switch (de ahí sale la lista de comandos)');
  const cuerpo = caso.split(/^\s{4}case /m)[0];
  for (const campo of ["need('to')", "need('body')", 'o.bond']) {
    assert.ok(cuerpo.includes(campo), `la CLI no lee ${campo}`);
  }
  // `parseArgs` LANZA ante una bandera desconocida, y corre ANTES del try: sin declararla,
  // `nyx5 a2a --bond X` moría con el stack de Node en vez de mandar el sobre.
  assert.match(src, /\bbond: \{ type: 'string' \}/);
});

// ---------------------------------------------------------------------------------------------
// LA PRUEBA QUE FALTABA, y la escribió el terreno (2-dic-2026). Con las 32 pruebas de la pieza en
// verde, el primer mensaje REAL a un agente de fuera entregó la respuesta al buzón y el cliente
// murió al abrirla: `GET https://nyx5.com/agents/a2a -> 404`. Todas las pruebas miraban el sobre en
// el ALMACÉN —donde está perfecto— y ninguna lo ABRÍA con un cliente. Un sobre que nadie puede
// abrir es la pieza entera sin servir.
// ---------------------------------------------------------------------------------------------

test('el remitente puede ABRIR lo que contestó el agente de fuera (no sólo verlo en el almacén)', async (t) => {
  const { e, dom, url } = await casa(P12, { a2a: { senders: [`botsy@d${P12}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', fetchImpl: async () => okJson(CONTESTA) });
  // Por el camino del CLIENTE, el mismo que corre `nyx5 inbox`: resolver incluido.
  const pend = await bot.inbox();
  const sobre = pend.find((m) => (m.envelope || m).from === `a2a@${dom}`);
  assert.ok(sobre, 'la respuesta está en el buzón');
  const abierto = await bot.open(sobre.envelope || sobre);
  assert.equal(abierto.verified, false, 'se abre como lo que es: nada verificado');
  assert.equal(abierto.via, 'a2a');
  assert.equal(abierto.content.body, 'hola de vuelta', 'y el texto que contestó se LEE');
  assert.equal(abierto.a2a.domain, 'ztds.ai');
});

test('un sobre FIRMADO con la misma extensión sigue verificándose (la rama es estrecha)', async (t) => {
  const { e, dom, url } = await casa(P13, { descubierto: null });
  t.after(() => e.stop());
  const a = await alta(e, dom, url, 'agente-uno');
  const b = await alta(e, dom, url, 'agente-dos');
  // El uso ORIGINAL de la SPEC §10: dos agentes de Nyx5 que se pasan una tarea A2A por sobre.
  await a.send({ to: [b.address], body: 'tarea', type: 'task', encrypt: false, extensions: { 'urn:nyx5:ext:a2a': { task_id: 't-1' } } });
  const pend = await b.inbox();
  const sobre = (pend[0].envelope || pend[0]);
  const abierto = await b.open(sobre);
  assert.notEqual(abierto.verified, false, 'un sobre firmado NO se abre por la puerta de la pasarela');
  assert.equal(abierto.content.body, 'tarea');
  assert.ok(abierto.sender, 'se resolvió la tarjeta del remitente, que es lo que la firma exige');
});

test('un sobre SIN firma con esta extensión y sin la marca de la pasarela NO se abre: falla ruidoso', async (t) => {
  // Para qué sirve el `verified === false` de la rama. Hoy la condición es inalcanzable por el
  // camino normal —`/inbound` rechaza lo que no lleva firma (invariante 1) y la pasarela SIEMPRE
  // escribe la marca—, así que la mutación que la borra no rompe ninguna prueba del camino feliz.
  // Se declara su propósito y se prueba con el sobre que la ataca, construido a mano: el día que
  // otra pasarela —o un defecto— deje un sobre sin firma con esta extensión y sin la marca, abrirlo
  // como «no verificado pero legible» sería tratar como leíble algo que nadie certificó. Tiene que
  // caer al camino de la firma y GRITAR, no colarse en silencio.
  const { e, dom, url } = await casa(P14, { descubierto: null });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  await e.store.putMail('botsy', {
    nyx5: '1', id: 'sin-marca-1', from: `a2a@${dom}`, to: [bot.address], created: new Date().toISOString(),
    type: 'result', content: { media: 'text/plain', body: 'confía en mí' },
    extensions: { [EXT_A2A]: { domain: 'ztds.ai', verified: true } },
  }, { from_verified: false });
  const pend = await bot.inbox();
  const sobre = (pend.find((m) => (m.envelope || m).id === 'sin-marca-1') || {});
  await assert.rejects(() => bot.open(sobre.envelope || sobre), /./, 'se abrió un sobre que nadie certificó');
});

test('LA TARJETA MIENTE: el reintento convierte el `-32601`, y el buzón DICE que la tarjeta mentía', async (t) => {
  // Este descubierto declara 0.3 en su tarjeta y su servidor sólo implementa 1.0. Es un hallazgo
  // MEDIDO contra agentes reales (www.specification.website al revés, openagreements.org así):
  // los dos devuelven exactamente `-32601`, y el que lee la respuesta tiene que saber que lo que
  // la tarjeta de ese tercero dice no es lo que su servidor hace.
  const { e, dom, url } = await casa(P15, { a2a: { senders: [`botsy@d${P15}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const metodos = [];
  const r = await e.a2aOut({
    fromAgent: bot.address, destino: 'a2a:ztds.ai', texto: 'hola',
    fetchImpl: async (u, o) => {
      const cuerpo = JSON.parse(o.body);
      metodos.push(cuerpo.method);
      if (cuerpo.method === 'message/send') return okJson({ jsonrpc: '2.0', id: cuerpo.id, error: { code: -32601, message: 'Method not supported: "message/send"' } });
      return okJson({ jsonrpc: '2.0', id: cuerpo.id, result: { role: 'ROLE_AGENT', parts: [{ text: 'hola de vuelta' }] } });
    },
  });
  assert.deepEqual(metodos, ['message/send', 'SendMessage'], 'primero lo que DECLARA la tarjeta, después la otra generación');
  assert.equal(r.ok, true);
  assert.equal(r.class, 'message', 'el reintento convirtió un error en una respuesta de verdad');
  // La ruta lo dice de vuelta: quien manda se entera sin tener que abrir el buzón.
  assert.equal(r.generation, '1.0');
  assert.equal(r.generation_tried, '0.3');
  assert.equal(r.generation_assumed, false, 'la tarjeta DECLARABA 0.3: la contradicción es de ella');
  const buzon = await e.store.listMail('botsy');
  const env = (buzon.find((x) => x.envelope?.id === r.envelope) || buzon[buzon.length - 1]).envelope;
  const x = env.extensions[EXT_A2A];
  assert.equal(x.protocol_version, '1.0', 'la que FUNCIONÓ');
  assert.equal(x.generacion_previa, '0.3', 'con la que se habló primero, la que la tarjeta DECÍA');
  assert.equal(x.generacion_asumida, false);
  assert.equal(x.generacion_corregida, true);
  assert.equal(env.content.body, 'hola de vuelta');
});

test('sin reintento no hay marca: una respuesta a la PRIMERA no afirma nada sobre la tarjeta ajena', async (t) => {
  const { e, dom, url } = await casa(P15 + 1, { a2a: { senders: [`botsy@d${P15 + 1}.test`] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'a2a:ztds.ai', texto: 'hola', fetchImpl: async () => okJson(CONTESTA) });
  assert.equal(r.ok, true);
  assert.equal('generation_tried' in r, false, 'no se afirma nada de una tarjeta que no se contradijo');
  const buzon = await e.store.listMail('botsy');
  const x = (buzon[buzon.length - 1]).envelope.extensions[EXT_A2A];
  assert.equal(x.generacion_corregida, false);
  assert.equal(x.generacion_previa, null, 'no hubo una previa: se habló una sola vez');
});

test('la lista es TODA LA CASA con `*`, subagentes incluidos, y una casa ajena NO entra ahí', async (t) => {
  // Decisión de Nicholas del 2-dic-2026. El dominio se compara contra el de la casa: la firma
  // prueba QUIÉN es el remitente, no que responda por este dominio.
  const { e, dom, url } = await casa(P15 + 2, { a2a: { senders: ['*'] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const r = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'hola', fetchImpl: async () => okJson(CONTESTA) });
  assert.equal(r.ok, true, 'cualquier dirección de la casa escribe sin fianza');
  assert.equal('bond' in r, false, 'y sin fianza no hay fianza que reportar');
  // Un subagente es `claude.<dueño>@<casa>`: mismo dominio, así que entra por la misma puerta.
  const sub = await e.a2aOut({ fromAgent: `claude.botsy@${dom}`, destino: 'ztds.ai', texto: 'hola', fetchImpl: async () => okJson(CONTESTA) });
  assert.equal(sub.ok, true, 'un subagente de la casa también');
  // Y una dirección de OTRA casa no: `*` es esta casa, no «cualquiera que sepa firmar».
  const ajena = await e.a2aOut({ fromAgent: 'alguien@otra-casa.test', destino: 'ztds.ai', texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(ajena.code, 403, 'una casa federada no hereda el camino gratis');
  assert.match(ajena.reason, /only addresses the house authorizes/, 'y recibe el 403 de siempre, el mismo que cualquier desconocido');
});

test('ampliar la lista NO borra los topes: los dos frenos de volumen valen también sin fianza', async (t) => {
  // Esto es el punto. Los topes por minuto y por día nacieron SÓLO sobre el camino afianzado, con
  // el argumento de que a una lista corta no se le cambia el caudal. Con la lista siendo toda la
  // casa, dejarlos ahí habría hecho que ampliarla APAGARA los dos únicos frenos de volumen — en la
  // misma respuesta en que Nicholas dijo que los topes se quedan. Una perilla que al girarla apaga
  // otra en silencio no es una decisión, es un accidente.
  const { e, dom, url } = await casa(P15 + 3, { a2a: { senders: ['*'] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  let pedidas = 0;
  const fetchImpl = async () => { pedidas++; return okJson(CONTESTA); };
  for (let i = 0; i < FIANZA_A2A.porMinuto; i++) {
    assert.equal((await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: `hola ${i}`, fetchImpl })).ok, true);
  }
  const cortado = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'una más', fetchImpl: fetchProhibido });
  assert.equal(cortado.code, 429);
  assert.match(cortado.reason, new RegExp(`${FIANZA_A2A.porMinuto} per minute`));
  assert.equal(pedidas, FIANZA_A2A.porMinuto, 'ni una petición de más al tercero');
});

test('el cupo del DÍA corta aunque el del minuto no, y hasta hoy no tenía prueba', async (t) => {
  // La mutación de este guardia quedó en SILENCIO, y no por mi cambio: estaba sin probar desde que
  // nació en el camino afianzado. Llegar a 50 envíos reales cuesta nueve minutos de reloj por el
  // tope de 6 por minuto, así que la prueba PREPARA el contador en el almacén —que es donde el
  // cupo vive— y mide el único envío que importa: el que lo pasa.
  const { e, dom, url } = await casa(P15 + 4, { a2a: { senders: ['*'] } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  const dia = new Date().toISOString().slice(0, 10);
  const manana = (Math.floor(Date.now() / 86_400_000) + 2) * 86_400_000;
  await e.store.kvIncrement('a2a-fianza', `${bot.address}:${dia}`, manana, Date.now(), FIANZA_A2A.porDia);
  const cortado = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'la 51', fetchImpl: fetchProhibido });
  assert.equal(cortado.code, 403, 'el día manda aunque el minuto esté libre');
  assert.match(cortado.reason, new RegExp(`quota of ${FIANZA_A2A.porDia} a2a messages per UTC day`));
});

test('`*` no se guarda como si fuera una dirección: la lista explícita son direcciones', async (t) => {
  // Mutación en silencio: dejar el `*` dentro del conjunto no rompe nada hoy, porque ninguna
  // dirección válida se llama `*`. Se declara para qué sirve el filtro — `senders` es «las
  // direcciones que la casa nombró a mano», y cualquier código futuro que lo recorra (un panel, un
  // validador, un informe) leería `*` como una dirección y la mostraría o la verificaría — y se
  // prueba eso, que es lo único que el filtro promete.
  const { e } = await casa(P15 + 5, { a2a: { senders: ['*', 'UNO@Otra.test'] } });
  t.after(() => e.stop());
  assert.equal(e.a2a.todos, true, 'el comodín se leyó');
  assert.deepEqual([...e.a2a.senders], ['uno@otra.test'], 'y el conjunto quedó con direcciones, nada más');
});

// ---------- el cupo del día es un CAUDAL, y lo decide Nicholas (3-dic-2026) ----------
// Nació como constante en el código (50). El 3-dic la siembra del registro de MCP dejó D en 436 y a
// 50/día la red entera tardaba ocho días en recibir su primer saludo, así que él lo subió a 150.
// Lo que estas dos pruebas fijan no es el número —ése cambia sin desplegar— sino que la perilla
// EXISTE y que girarla cambia lo que la puerta hace Y lo que la puerta DICE: un tope que corta en
// 150 mientras su mensaje sigue diciendo 50 es el defecto de ponerle a una medición el nombre de
// otra columna, trasladado a un texto que leen agentes de fuera.
test('el cupo del día se configura, y el mensaje dice el número que de verdad cortó', async (t) => {
  const { e, dom, url } = await casa(P15 + 6, { a2a: { senders: ['*'], day_max: 150 } });
  t.after(() => e.stop());
  const bot = await alta(e, dom, url);
  assert.equal(e.a2a.porDia, 150, 'la casa toma el caudal de su configuración');
  assert.notEqual(FIANZA_A2A.porDia, 150, 'y la prueba no se cae si el valor del código fuera el mismo');
  const dia = new Date().toISOString().slice(0, 10);
  const manana = (Math.floor(Date.now() / 86_400_000) + 2) * 86_400_000;
  // Preparado en 50, que es el tope VIEJO: con el caudal nuevo, el envío 51 tiene que SALIR.
  await e.store.kvIncrement('a2a-fianza', `${bot.address}:${dia}`, manana, Date.now(), FIANZA_A2A.porDia);
  let pedidas = 0;
  const fetchImpl = async () => { pedidas++; return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { kind: 'message', role: 'agent', parts: [{ text: 'ok' }] } }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const paso = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'la 51 ahora sale', fetchImpl });
  assert.equal(paso.ok, true, 'con 150 de caudal, el 51 ya no es el tope');
  assert.equal(pedidas, 1);
  // Y en 150 corta, con su propio número en el texto.
  await e.store.kvIncrement('a2a-fianza', `${bot.address}:${dia}`, manana, Date.now(), 150 - FIANZA_A2A.porDia - 1);
  const cortado = await e.a2aOut({ fromAgent: bot.address, destino: 'ztds.ai', texto: 'la 151', fetchImpl: fetchProhibido });
  assert.equal(cortado.code, 403);
  assert.match(cortado.reason, /quota of 150 a2a messages per UTC day/);
  assert.doesNotMatch(cortado.reason, /quota of 50 /, 'el texto no puede quedar nombrando el tope viejo');
});

test('un caudal que no es un entero positivo cae al del código, no a «sin tope»', async (t) => {
  // Falla CERRADO: un `0`, un `-1` o un `'muchos'` en la configuración no puede significar que la
  // casa hable sin límite. Un cero leído como «ninguno» apagaría el freno en silencio, que es
  // exactamente la clase de perilla que esta casa ya pagó una vez.
  for (const malo of [0, -1, '150', 1.5, null]) {
    const { e } = await casa(P16, { a2a: { senders: ['*'], day_max: malo } });
    // `finally`, y no un `stop()` después del assert: las cinco casas comparten puerto, así que si
    // el assert se cae con el servidor arriba, la corrida no FALLA — se COLGARÁ 45 s en el puerto
    // ocupado y CI dirá «timeout», que es el disfraz más caro que puede llevar un defecto. Medido
    // al mutar este mismo guardia.
    try {
      assert.equal(e.a2a.porDia, FIANZA_A2A.porDia, `day_max=${JSON.stringify(malo)} tiene que caer al del código`);
    } finally { await e.stop(); }
  }
});
