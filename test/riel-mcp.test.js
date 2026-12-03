// node --test test/
// EL RIEL MCP (NX-RED-8, 3-dic-2026): alcanzar a un agente que habla MCP y no A2A.
//
// POR QUÉ ESTA PIEZA, con el número que la pidió: la siembra del registro oficial de MCP terminó el
// 3-dic con 2.406 hosts y 252 alcanzados (10,5%). Los 2.154 restantes publican un servidor MCP y
// NINGUNA tarjeta A2A, que era el único riel que la casa hablaba. Detrás de esto hay ~5.400 agentes
// inalcanzables por el riel viejo, contra ~380 que quedan por A2A.
//
// LO QUE ESTAS PRUEBAS CUIDAN, en orden de lo que de verdad se puede romper:
//  1. **`tools/call` NO SE LLAMA NUNCA.** Es el único verbo de MCP que le cuesta plata al otro
//     lado. El fetch de TODA la suite GRITA si alguien lo manda, así que la regla no depende de que
//     una prueba se acuerde de comprobarla: la rompe cualquiera.
//  2. **el endpoint no se adivina.** Sin endpoint declarado por su dueño no se sale a la red, y el
//     fetch grita si alguien prueba `/mcp` por su cuenta.
//  3. **las dos generaciones y los dos transportes.** Un servidor que rechaza la versión nueva se
//     reintenta con la vieja; una respuesta por `text/event-stream` se lee igual que una JSON. Es
//     la lección del riel A2A: una fija de una unidad no caza un defecto de dos.
//  4. **una promesa no entra al directorio.** Un 401, un servidor sin herramientas y un endpoint
//     que apunta a OTRO host no dejan entrada, y la razón sale nombrada.
//  5. **lo propio se lista.** Esta casa sirve su propio MCP en `/mcp`: su dominio no es un
//     descubrimiento.
//  6. **la espera por dominio lleva el riel.** Descubrir por A2A no puede dejar ciego al riel MCP
//     una hora: son dos endpoints distintos del mismo host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { descubrirMcp, saludarMcp, normalizarMcp, leerJsonRpc, claveEspera, VERSIONES, RIEL_MCP, NS } from '../src/correo/riel-mcp.js';
import { CLASE } from '../src/correo/descubridor.js';

const json = (o, extra = {}) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' }, ...extra });
// Una FUNCIÓN y no una constante: un `Response` se consume una sola vez, así que compartir el
// objeto hacía que la primera prueba se lo comiera y las demás vieran `robots_inalcanzable`. Un
// defecto de la prueba que se lee igual que un defecto del módulo.
const robotsLibre = () => new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } });

const HERRAMIENTAS = [
  { name: 'buscar', title: 'Buscar', description: 'busca cosas' },
  { name: 'resumir', description: 'resume cosas' },
];

/**
 * Un servidor MCP ajeno, de mentira pero con la forma real. `opciones`:
 *   versiones: las que acepta (una `initialize` con otra vuelve error -32602, como hacen los reales)
 *   sse: contesta `text/event-stream`, y con un `ping` ANTES de la respuesta
 *   tools: la lista de herramientas (vacía = servidor sin nada que ofrecer)
 *   estado: un http crudo en vez de contestar (401, 404...)
 *
 * Y el grito: `tools/call` y cualquier POST a un endpoint que no sea el declarado hacen fallar la
 * prueba desde el fetch, no desde un assert que haya que acordarse de escribir.
 */
function casaAjena({ versiones = ['2025-11-25'], sse = false, tools = HERRAMIENTAS, estado = null, endpoint = 'https://ajena.com/mcp' } = {}) {
  const pedidas = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/robots.txt')) return robotsLibre();
    // Streamable HTTP exige que el cliente acepte LAS DOS formas, porque el servidor elige cuál
    // contesta. Un servidor real devuelve 406 si no; este lo hace fallar, que es más barato de leer.
    const acepta = String(init.headers?.accept || '');
    assert.ok(acepta.includes('application/json') && acepta.includes('text/event-stream'), `el cliente tiene que aceptar las dos formas, y mandó "${acepta}"`);
    const cuerpo = init.body ? JSON.parse(init.body) : null;
    pedidas.push({ url: u, method: cuerpo?.method ?? null });
    assert.notEqual(cuerpo?.method, 'tools/call', 'EL RIEL DE DESCUBRIMIENTO NO LLAMA HERRAMIENTAS: eso le cuesta plata al otro lado');
    assert.equal(u, endpoint, `sólo se habla con el endpoint que su dueño declaró, y se pidió ${u}`);
    if (estado) return new Response('no', { status: estado });
    if (cuerpo?.id === undefined) return new Response('', { status: 202 });
    const responder = (result) => {
      const sobre = { jsonrpc: '2.0', id: cuerpo.id, result };
      if (!sse) return json(sobre);
      // Un `ping` primero: un lector que tome la primera línea `data:` leería el ping como la
      // respuesta. Así es como un servidor bueno se lee como servidor roto.
      const texto = `event: ping\ndata: {"jsonrpc":"2.0","method":"ping"}\n\ndata: ${JSON.stringify(sobre)}\n\n`;
      return new Response(texto, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    if (cuerpo.method === 'initialize') {
      const pedida = cuerpo.params?.protocolVersion;
      if (!versiones.includes(pedida)) return json({ jsonrpc: '2.0', id: cuerpo.id, error: { code: -32602, message: `unsupported protocol version ${pedida}` } });
      return responder({ protocolVersion: pedida, capabilities: { tools: {} }, serverInfo: { name: 'ajena', title: 'La Casa Ajena', version: '3.1' }, instructions: 'pide lo que quieras' });
    }
    if (cuerpo.method === 'tools/list') return responder({ tools });
    return json({ jsonrpc: '2.0', id: cuerpo.id, error: { code: -32601, message: 'no' } });
  };
  return { fetchImpl, pedidas };
}

const fetchProhibido = async (url) => {
  if (String(url).endsWith('/robots.txt')) return robotsLibre();
  throw new Error(`no se le puede pedir NADA a nadie en este caso, y se pidió ${url}`);
};

// Un almacén mínimo: lo único que el riel le pide es la espera atómica y el guardado.
function almacen() {
  const kv = new Map(); const guardadas = [];
  return {
    guardadas, kv,
    async kvPutIfAbsent(ns, clave) { const k = `${ns}/${clave}`; if (kv.has(k)) return false; kv.set(k, 1); return true; },
    async descubiertoPut(e) { guardadas.push(e); },
  };
}

test('un servidor MCP que contesta deja una entrada con sus herramientas', async () => {
  const { fetchImpl, pedidas } = casaAjena();
  const store = almacen();
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store });
  assert.equal(r.skipped.length, 0, `no debería saltarse nada: ${JSON.stringify(r.skipped)}`);
  assert.equal(r.found.length, 1);
  const e = r.found[0];
  assert.equal(e.class, CLASE, 'la clase va primero y es constante');
  assert.equal(e.rail, RIEL_MCP);
  assert.equal(e.consent, 'none', 'nunca consintió nada nuestro, y está en el dato');
  assert.equal(e.id, 'mcp:ajena.com');
  assert.equal(e.name, 'La Casa Ajena', 'el `title` manda sobre el `name` cuando está');
  assert.equal(e.agent_version, '3.1');
  assert.equal(e.protocol_version, '2025-11-25');
  assert.deepEqual(e.tools.map((t) => t.name), ['buscar', 'resumir']);
  assert.equal(e.description, 'pide lo que quieras', 'las `instructions` son lo más parecido a una descripción, y se dice de dónde vienen');
  assert.ok(e.sha256 && e.bytes > 0, 'la entrada se puede auditar contra lo que llegó');
  assert.equal(r.saved, 1);
  assert.equal(store.guardadas.length, 1);
  // El saludo completo y NADA más: initialize, la notificación, tools/list.
  assert.deepEqual(pedidas.map((p) => p.method), ['initialize', 'notifications/initialized', 'tools/list']);
});

test('la respuesta por `text/event-stream` se lee igual, y un `ping` antes no la tapa', async () => {
  const { fetchImpl } = casaAjena({ sse: true });
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(r.skipped.length, 0, `${JSON.stringify(r.skipped)}`);
  assert.equal(r.found.length, 1, 'un servidor que contesta SSE no es un servidor roto');
  assert.deepEqual(r.found[0].tools.map((t) => t.name), ['buscar', 'resumir']);
});

test('un servidor que no habla la versión nueva se reintenta con la vieja', async () => {
  // El defecto que esto evita es el mismo del riel A2A: clavar una sola forma deja sin riel a la
  // mitad del terreno. Acá el servidor sólo habla la PRIMERA que existió.
  const { fetchImpl, pedidas } = casaAjena({ versiones: ['2024-11-05'] });
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(r.found.length, 1, `se tenía que acordar en la vieja: ${JSON.stringify(r.skipped)}`);
  assert.equal(r.found[0].protocol_version, '2024-11-05', 'la versión que queda es la ACORDADA, no la que pedimos primero');
  const ofrecidas = pedidas.filter((p) => p.method === 'initialize').length;
  assert.equal(ofrecidas, VERSIONES.indexOf('2024-11-05') + 1, 'se probaron las nuevas EN ORDEN y se paró en la que acordó: ni una de más');
});

test('ninguna versión acordada deja la razón de la ÚLTIMA, y no entra nada', async () => {
  const { fetchImpl } = casaAjena({ versiones: ['1999-01-01'] });
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(r.found.length, 0);
  assert.match(r.skipped[0].reason, /initialize_error:-32602/);
});

test('un 401 es un servidor que existe y no nos deja: una promesa no entra al directorio', async () => {
  // Y es el caso de NUESTRO propio `/mcp`, que pide OAuth: un clasificador de lo ajeno que guardara
  // esto se contaría a sí mismo como descubrimiento.
  const { fetchImpl } = casaAjena({ estado: 401 });
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(r.found.length, 0);
  assert.equal(r.skipped[0].reason, 'necesita_credencial:http_401');
});

test('un servidor sin una sola herramienta no deja entrada', async () => {
  const { fetchImpl } = casaAjena({ tools: [] });
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(r.found.length, 0, 'un saludo sin nadie detrás no es un agente alcanzado');
  assert.equal(r.skipped[0].reason, 'sin_herramientas');
});

test('el endpoint NO SE ADIVINA: sin uno declarado no se le pide nada a nadie', async () => {
  const r = await descubrirMcp({ domain: 'ajena.com' }, { fetchImpl: fetchProhibido, store: almacen() });
  assert.equal(r.found.length, 0);
  assert.equal(r.skipped[0].reason, 'sin_endpoint_declarado');
});

test('un endpoint que apunta a OTRO host no es un descubrimiento, es una confusión', async () => {
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://otra.com/mcp' }, { fetchImpl: fetchProhibido, store: almacen() });
  assert.equal(r.found.length, 0);
  assert.equal(r.skipped[0].reason, 'endpoint_de_otro_host');
  assert.equal(r.skipped[0].host, 'otra.com');
});

test('la casa PROPIA no se descubre, y se sabe por nombre antes de pedir nada', async () => {
  const r = await descubrirMcp({ domain: 'nyx5.com', endpoint: 'https://nyx5.com/mcp' }, { fetchImpl: fetchProhibido, store: almacen(), casasPropias: ['nyx5.com', 'b.nyx5.com'] });
  assert.equal(r.found.length, 0);
  assert.equal(r.skipped[0].reason, 'es_casa_propia');
});

test('sin almacén no se sale a la red: la espera por dominio no puede depender de que alguien la pase', async () => {
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl: fetchProhibido });
  assert.equal(r.skipped[0].reason, 'sin_almacen_para_la_espera');
});

test('la espera lleva el RIEL en la clave: descubrir por A2A no deja ciego al riel MCP una hora', async () => {
  // Son dos endpoints distintos del mismo host. Con la clave compartida, una pasada A2A se comía la
  // de MCP y el dominio quedaba sin mirar por su otro riel hasta la hora siguiente.
  const store = almacen();
  await store.kvPutIfAbsent(NS, 'ajena.com');          // la pasada A2A ya tomó la suya
  const { fetchImpl } = casaAjena();
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store });
  assert.equal(r.found.length, 1, 'el riel MCP tiene su propia espera');
  assert.notEqual(claveEspera('ajena.com'), 'ajena.com');
  // Y la suya SÍ la topa a ella misma.
  const otra = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store });
  assert.equal(otra.skipped[0].reason, 'espera_por_dominio');
});

test('el robots manda también acá, y con el camino REAL del endpoint', async () => {
  let pedidoAlEndpoint = false;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /mcp\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    pedidoAlEndpoint = true;
    throw new Error('no se debía pedir');
  };
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(pedidoAlEndpoint, false, 'si el robots lo prohíbe, no se pide');
  assert.equal(r.skipped[0].reason, 'robots_prohibe');
});

test('un robots que no se puede leer (5xx) se lee como prohibición, igual que en el riel A2A', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/robots.txt')) return new Response('', { status: 503 });
    throw new Error('no se debía pedir');
  };
  const r = await descubrirMcp({ domain: 'ajena.com', endpoint: 'https://ajena.com/mcp' }, { fetchImpl, store: almacen() });
  assert.equal(r.skipped[0].reason, 'robots_503');
});

test('`leerJsonRpc` no toma un evento ajeno por respuesta', () => {
  const sse = 'event: ping\ndata: {"jsonrpc":"2.0","method":"ping"}\n\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n';
  assert.deepEqual(leerJsonRpc(sse, 'text/event-stream', 7).sobre.result, { ok: true });
  assert.equal(leerJsonRpc('no es json', 'application/json', 1).reason, 'json_invalido');
  assert.equal(leerJsonRpc('event: ping\ndata: {"method":"ping"}\n\n', 'text/event-stream', 9).reason, 'sse_sin_respuesta');
});

test('un endpoint hacia adentro no se habla ni se guarda', async () => {
  for (const malo of ['http://ajena.com/mcp', 'https://localhost/mcp', 'https://10.0.0.5/mcp', 'https://router/mcp', 'https://169.254.169.254/mcp']) {
    const r = await descubrirMcp({ domain: 'ajena.com', endpoint: malo }, { fetchImpl: fetchProhibido, store: almacen() });
    assert.equal(r.found.length, 0, `${malo} no puede dejar entrada`);
    assert.equal(r.skipped[0].reason, 'endpoint_no_https_publico', `${malo}: ${r.skipped[0].reason}`);
  }
  // Y el mismo guardia en la capa de abajo, por si alguien llama a `saludarMcp` sin pasar por acá.
  assert.equal((await saludarMcp('https://127.0.0.1/mcp', { fetchImpl: fetchProhibido })).reason, 'endpoint_no_https_publico');
});

test('`normalizarMcp` exige nombre legible y no inventa descripción', () => {
  const base = { domain: 'ajena.com', endpoint: 'https://ajena.com/mcp', source_url: 'https://ajena.com/mcp', fetched_at: '2026-12-03T00:00:00.000Z', sha256: 'x', bytes: 1 };
  assert.equal(normalizarMcp({ init: { serverInfo: {} }, tools: HERRAMIENTAS }, base).reason, 'sin_nombre_legible');
  const sinInstrucciones = normalizarMcp({ init: { serverInfo: { name: 'pelado' } }, tools: HERRAMIENTAS, version: '2025-06-18' }, base);
  assert.equal(sinInstrucciones.entry.name, 'pelado');
  assert.equal(sinInstrucciones.entry.description, null, 'sin `instructions` la descripción es null, no un invento');
});
