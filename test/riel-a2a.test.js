// Nyx5/1 — HABLARLE POR SU RIEL (NX-RED-4).
//
// Los casos NO son inventados. Las entradas se CONSTRUYEN con el normalizador del descubridor a
// partir de las tres Agent Cards reales de `test/fixtures/a2a/`, así que lo que se prueba es lo que
// de verdad sale de producción; y los bindings raros (`HTTP`, `MCP`, una URL dentro del campo del
// transporte) salen del censo de los 52 descubiertos del 2-dic-2026.
//
// Lo que estas pruebas fijan, que es lo que hace que la pieza valga algo:
//   1. la forma del cuerpo es la de la generación que la TARJETA declara, campo por campo;
//   2. un riel que no sabemos hablar no gasta NI UNA petición a un tercero;
//   3. nunca se construye una ruta sobre el servidor de otro;
//   4. un estado que no conocemos es `desconocido`, nunca `completado`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizarA2A } from '../src/correo/descubridor.js';
import {
  hablarA2A, cuerpoA2A, cabecerasA2A, leerRespuestaA2A, endpointParaHablar, generacionDe,
  GEN_10, GEN_03, ESTADOS, UA,
} from '../src/correo/riel-a2a.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'a2a');
// Una entrada real: la misma que guarda la casa, armada por el mismo normalizador.
const entrada = (archivo, domain) => {
  const card = JSON.parse(fs.readFileSync(path.join(FIX, archivo), 'utf8'));
  const r = normalizarA2A(card, { domain, source_url: `https://${domain}/.well-known/agent-card.json`, fetched_at: '2026-12-02T22:00:00.000Z', sha256: 'x'.repeat(64), bytes: 100 });
  assert.ok(r.entry, `la tarjeta real de ${domain} tiene que normalizar: ${r.reason}`);
  return r.entry;
};
// Un fetch que GRITA si alguien lo llama. Es el guardia de «cero peticiones».
const fetchProhibido = () => { throw new Error('no se le pide NADA a un tercero por un riel que no hablamos'); };
const respuesta = (json, { status = 200 } = {}) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json) });

test('la generación sale de lo que declara la tarjeta, y una versión rara cae en la forma MÁS publicada', () => {
  // Las tres reales: specification.website dice 1.0, Atlassian dice 0.3.0, agents.ml no dice nada.
  assert.equal(generacionDe(entrada('www.specification.website.agent-card.json', 'www.specification.website')), GEN_10);
  assert.equal(generacionDe(entrada('a2a.atlassian.com.agent.json', 'a2a.atlassian.com')), GEN_03);
  // agents.ml no trae `protocolVersion` de primer nivel, pero SÍ en la interfaz, y el normalizador
  // del descubridor ya lo resuelve de ahí (`card.protocolVersion || endpoints[0].protocol_version`).
  // O sea que la versión se lee del mismo lugar del que se leyó el endpoint, que es lo correcto.
  assert.equal(generacionDe(entrada('agents.ml.agent-card.json', 'agents.ml')), GEN_10, 'la versión de la interfaz cuenta');
  // Y una entrada que de verdad no declara nada cae en la forma vieja, que es la más publicada.
  assert.equal(generacionDe({ protocol_version: null }), GEN_03, 'sin versión en ninguna parte, la forma vieja');
  // `'2025-11-25'` es de una tarjeta REAL del censo: alguien puso una fecha donde va la versión.
  assert.equal(generacionDe({ protocol_version: '2025-11-25' }), GEN_03);
  assert.equal(generacionDe({ protocol_version: '1.2' }), GEN_10);
  assert.equal(generacionDe({}), GEN_03);
});

test('el cuerpo de la 1.0 es el del proto: sin `kind`, rol por el nombre del enum', () => {
  const { cuerpo } = cuerpoA2A({ gen: GEN_10, texto: 'hola', messageId: 'm-1', id: 7 });
  assert.deepEqual(cuerpo, {
    jsonrpc: '2.0', id: 7, method: 'SendMessage',
    params: { message: { messageId: 'm-1', role: 'ROLE_USER', parts: [{ text: 'hola' }] } },
  });
  // El apéndice A.2.1 de la 1.0 se titula «Kind Discriminator Removed»: mandarlo es mandar un campo
  // que su esquema eliminó.
  assert.equal('kind' in cuerpo.params.message, false);
  assert.equal('kind' in cuerpo.params.message.parts[0], false);
  // La 1.0 dice que un `taskId` del cliente para crear tarea NO está soportado, y el `contextId` lo
  // genera el otro lado: un opcional vacío sería ofrecer un dato que no tenemos.
  assert.equal('taskId' in cuerpo.params.message, false);
  assert.equal('contextId' in cuerpo.params.message, false);
});

test('el cuerpo de la 0.3 es el de sus tipos: `kind` obligatorio en el mensaje Y en la parte', () => {
  const { cuerpo } = cuerpoA2A({ gen: GEN_03, texto: 'hola', messageId: 'm-2', id: 1 });
  assert.deepEqual(cuerpo, {
    jsonrpc: '2.0', id: 1, method: 'message/send',
    params: { message: { kind: 'message', messageId: 'm-2', role: 'user', parts: [{ kind: 'text', text: 'hola' }] } },
  });
  // `types.ts` del tag v0.3.0 declara `readonly kind: "message"` y `readonly kind: "text"` como
  // obligatorios, y el rol como `"user" | "agent"`: `ROLE_USER` no está en ese enum.
  assert.equal(cuerpo.params.message.role, 'user');
});

test('un texto vacío no sale: no se le manda un sobre en blanco a un extraño', async () => {
  assert.equal(cuerpoA2A({ gen: GEN_10, texto: '   ' }).reason, 'texto_vacio');
  const r = await hablarA2A(entrada('a2a.atlassian.com.agent.json', 'a2a.atlassian.com'), { texto: '', fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'texto_vacio');
});

test('cada generación lleva las cabeceras de SU spec', () => {
  // 0.3 §3.2.1: el Content-Type de un JSON-RPC MUST ser application/json, y no define cabecera de
  // versión — mandarle una que no conoce puede hacerle devolver 400.
  const v = cabecerasA2A(GEN_03);
  assert.equal(v['content-type'], 'application/json');
  assert.equal('A2A-Version' in v, false);
  // 1.0 §11.1 + §3.6.2: application/a2a+json, y una cabecera de versión vacía se LEE como 0.3.
  const n = cabecerasA2A(GEN_10);
  assert.equal(n['content-type'], 'application/a2a+json');
  assert.equal(n['A2A-Version'], '1.0');
  for (const c of [v, n]) assert.equal(c['user-agent'], UA, 'quien llama se identifica');
});

test('`HTTP+JSON` se rechaza NOMBRÁNDOLO y sin gastar una petición: no se inventa la ruta de otro', async () => {
  // Es la tarjeta REAL de agents.ml. El binding es oficial y la razón de no hablarlo es que ninguna
  // de las dos specs dice si `/message:send` se concatena a la URL de la interfaz.
  const e = entrada('agents.ml.agent-card.json', 'agents.ml');
  assert.equal(e.endpoints[0].binding, 'HTTP+JSON');
  assert.equal(endpointParaHablar(e).reason, 'riel_no_soportado:HTTP+JSON');
  const r = await hablarA2A(e, { texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'riel_no_soportado:HTTP+JSON');
  assert.equal(r.enviado, undefined, 'una negativa previa a la petición no dice que se envió');
});

test('las dos tarjetas reales de JSONRPC se hablan por la URL TAL CUAL, sin agregarle camino', async () => {
  for (const [archivo, dominio, url] of [
    ['a2a.atlassian.com.agent.json', 'a2a.atlassian.com', 'https://a2a.atlassian.com/v1/rovo'],
    ['www.specification.website.agent-card.json', 'www.specification.website', 'https://mcp.specification.website/a2a/v1'],
  ]) {
    const via = endpointParaHablar(entrada(archivo, dominio));
    assert.equal(via.url, url, 'la URL de la interfaz ES el destino del POST');
    assert.equal(via.binding, 'JSONRPC');
    assert.equal(via.asumido, false);
  }
  // Y se comprueba en el camino completo: a dónde fue la petición de verdad.
  let visto = null;
  await hablarA2A(entrada('a2a.atlassian.com.agent.json', 'a2a.atlassian.com'), {
    texto: 'hola',
    fetchImpl: async (u, o) => { visto = { u, o }; return respuesta({ jsonrpc: '2.0', id: 1, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'ok' }] } }); },
  });
  assert.equal(visto.u, 'https://a2a.atlassian.com/v1/rovo', 'ni un segmento de más');
  assert.equal(visto.o.method, 'POST');
  // Una redirección en un POST manda a otro host el cuerpo que escribió uno de nuestros agentes.
  assert.equal(visto.o.redirect, 'manual');
});

test('un binding ausente se intenta como JSONRPC y la SUPOSICIÓN viaja en el resultado', async () => {
  // Son 20 de los 52 reales. La 0.3 declara `@default "JSONRPC"` para `preferredTransport` en sus
  // propios tipos, así que intentarlo es defendible; esconder que fue una suposición, no.
  const e = { rail: 'a2a', protocol_version: null, endpoints: [{ url: 'https://ztds.ai/a2a', binding: null }] };
  const via = endpointParaHablar(e);
  assert.equal(via.url, 'https://ztds.ai/a2a');
  assert.equal(via.asumido, true);
  const r = await hablarA2A(e, { texto: 'hola', fetchImpl: async () => respuesta({ jsonrpc: '2.0', id: 1, result: { kind: 'message', parts: [{ kind: 'text', text: 'hey' }] } }) });
  assert.equal(r.ok, true);
  assert.equal(r.binding_asumido, true);
});

test('un JSONRPC declarado le gana a uno sin declarar, y la suposición entonces NO se marca', () => {
  const via = endpointParaHablar({ endpoints: [{ url: 'https://ztds.ai/x', binding: null }, { url: 'https://ztds.ai/rpc', binding: 'jsonrpc' }] });
  assert.equal(via.url, 'https://ztds.ai/rpc', 'lo que el dueño declaró manda sobre lo que supondríamos');
  assert.equal(via.asumido, false);
  assert.equal(via.binding, 'JSONRPC');
});

test('un binding con basura se nombra RECORTADO: dos tarjetas reales traen una URL en ese campo', async () => {
  const e = { endpoints: [{ url: 'https://wulfkaal.github.io/colloquium/', binding: 'https://wulfkaal.github.io/colloquium/on-chain-agent-interface-v2-very-long' }] };
  const r = endpointParaHablar(e);
  assert.match(r.reason, /^riel_desconocido:/);
  assert.ok(r.reason.length <= 'riel_desconocido:'.length + 40, `un motivo de 300 caracteres no es un motivo: ${r.reason}`);
  // Los otros del censo real, cada uno nombrado y ninguno intentado.
  for (const b of ['HTTP', 'MCP', 'REST', 'HTTP+HTML']) {
    const x = await hablarA2A({ endpoints: [{ url: 'https://ztds.ai/a2a', binding: b }] }, { texto: 'hola', fetchImpl: fetchProhibido });
    assert.equal(x.ok, false);
    assert.match(x.reason, /^riel_(desconocido|no_soportado):/);
    assert.ok(x.reason.includes(b), `la razón tiene que nombrar lo que declaró: ${x.reason}`);
  }
});

test('un endpoint que no es https público no se habla, aunque la tarjeta lo declare JSONRPC', async () => {
  for (const u of ['http://a.test/rpc', 'https://localhost/rpc', 'https://10.0.0.1/rpc', 'https://router/rpc']) {
    const r = await hablarA2A({ endpoints: [{ url: u, binding: 'JSONRPC' }] }, { texto: 'hola', fetchImpl: fetchProhibido });
    assert.equal(r.ok, false, `${u} no debería hablarse`);
    // Y el motivo nombra la causa REAL. Decir `riel_desconocido:JSONRPC` sería mandar a quien lo
    // lea a construir un riel que ya está construido.
    assert.equal(r.reason, 'sin_endpoint_https_publico', `${u}: el motivo tiene que ser la URL, no el riel`);
  }
});

test('un riel que no es a2a se rechaza antes de todo: esta pieza habla UN protocolo', async () => {
  const r = await hablarA2A({ rail: 'acp', endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] }, { texto: 'hola', fetchImpl: fetchProhibido });
  assert.equal(r.reason, 'riel_ajeno:acp');
});

test('la respuesta se lee en las DOS formas, y lo que llega manda sobre lo que la tarjeta prometía', () => {
  // 0.3: discrimina por `kind` dentro del resultado.
  const a = leerRespuestaA2A({ result: { kind: 'task', id: 't1', contextId: 'c1', status: { state: 'working' } } });
  assert.equal(a.clase, 'task'); assert.equal(a.estado, 'trabajando'); assert.equal(a.task_id, 't1');
  // 1.0: discrimina por la CLAVE de nivel superior, porque `kind` fue eliminado.
  const b = leerRespuestaA2A({ result: { task: { id: 't2', status: { state: 'TASK_STATE_COMPLETED' }, artifacts: [{ parts: [{ text: 'listo' }] }] } } });
  assert.equal(b.clase, 'task'); assert.equal(b.estado, 'completado'); assert.deepEqual(b.textos, ['listo']);
  const c = leerRespuestaA2A({ result: { message: { messageId: 'x', role: 'ROLE_AGENT', parts: [{ text: 'hola de vuelta' }] } } });
  assert.equal(c.clase, 'message'); assert.equal(c.estado, 'contesto'); assert.deepEqual(c.textos, ['hola de vuelta']);
  // El texto del agente se junta del status, del historial y de los artefactos: es lo que una
  // persona querría leer, y cada generación lo pone en un lugar distinto.
  const d = leerRespuestaA2A({ result: { kind: 'task', status: { state: 'input-required', message: { parts: [{ kind: 'text', text: '¿qué repo?' }] } } } });
  assert.equal(d.estado, 'pide_datos'); assert.deepEqual(d.textos, ['¿qué repo?']);
});

test('un estado que no conocemos es `desconocido`, NUNCA `completado`', () => {
  for (const s of ['TASK_STATE_FUTURO', 'done', 'ok', '', 'constructor', 'toString']) {
    const r = leerRespuestaA2A({ result: { kind: 'task', status: { state: s } } });
    assert.equal(r.estado, 'desconocido', `${s} no se puede leer como terminado bien`);
  }
  // Y las dos listas completas siguen mapeando: si alguien borra una, esto grita.
  assert.equal(ESTADOS['TASK_STATE_AUTH_REQUIRED'], 'pide_credenciales');
  assert.equal(ESTADOS['auth-required'], 'pide_credenciales');
});

test('un `error` de JSON-RPC es una respuesta útil, no una caída', async () => {
  const r = await hablarA2A({ endpoints: [{ url: 'https://ztds.ai/rpc', binding: 'JSONRPC' }] }, {
    texto: 'hola',
    fetchImpl: async () => respuesta({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } }),
  });
  assert.equal(r.ok, true, 'el otro lado contestó: eso es información, no un fallo nuestro');
  assert.equal(r.respuesta.clase, 'error');
  assert.equal(r.respuesta.codigo, -32601);
  assert.equal(r.respuesta.estado, 'rechazado');
});

test('401 y 403 se nombran `pide_credenciales`: no es una caída y no se reintenta', async () => {
  for (const status of [401, 403]) {
    const r = await hablarA2A({ endpoints: [{ url: 'https://a2a.atlassian.com/v1/rovo', binding: 'JSONRPC' }] }, {
      texto: 'hola', fetchImpl: async () => ({ ok: false, status, text: async () => '' }),
    });
    assert.equal(r.reason, 'pide_credenciales');
    assert.equal(r.http, status);
    assert.equal(r.enviado, true, 'la petición SÍ salió, y eso se dice');
  }
});

test('una respuesta que no es JSON, o monstruosa, no se confunde con una contestación', async () => {
  const html = await hablarA2A({ endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] }, {
    texto: 'hola', fetchImpl: async () => respuestaCruda('<!doctype html><title>404</title>'),
  });
  assert.equal(html.ok, false);
  assert.equal(html.reason, 'respuesta_no_es_json');
  const gigante = await hablarA2A({ endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] }, {
    texto: 'hola', fetchImpl: async () => respuestaCruda('x'.repeat(300_000)),
  });
  assert.equal(gigante.reason, 'respuesta_demasiado_grande');
  // Un 200 con un cuerpo que parsea pero no es ni tarea ni mensaje tampoco pasa.
  const raro = await hablarA2A({ endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] }, {
    texto: 'hola', fetchImpl: async () => respuesta({ jsonrpc: '2.0', id: 1 }),
  });
  assert.equal(raro.reason, 'respuesta_sin_resultado');
});

const respuestaCruda = (s) => ({ ok: true, status: 200, text: async () => s });

test('un timeout dice que SÍ se envió: no distingue «no llegó» de «llegó y no contestó»', async () => {
  const r = await hablarA2A({ endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] }, {
    texto: 'hola', fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_contesto:TimeoutError');
  // Lo importante: si llegó, el otro lado puede haber hecho el trabajo. Quien lea esto no puede
  // concluir que no pasó nada.
  assert.equal(r.enviado, true);
});
