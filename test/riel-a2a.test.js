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
  GEN_10, GEN_03, ESTADOS, UA, METODO_NO_EXISTE, generacionAsumida, sobreDeRespuesta, EXT_A2A,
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

// ---------------------------------------------------------------------------------------------
// LA TARJETA MIENTE (medido en producción el 2-dic-2026, los cinco primeros mensajes reales).
// Dos de los tres fallos fueron la generación declarada contra la implementada, EN LOS DOS
// SENTIDOS. Los cuerpos de estas pruebas son los que contestaron esos servidores, textuales.
// ---------------------------------------------------------------------------------------------

// Un servidor que SÓLO implementa uno de los dos métodos, y contesta el -32601 real al otro.
const servidorQueSoloHabla = (metodo, { mensaje } = {}) => {
  const pedidos = [];
  const impl = async (url, opciones) => {
    const cuerpo = JSON.parse(opciones.body);
    pedidos.push({ url, metodo: cuerpo.method, version: opciones.headers['A2A-Version'] || null, tipo: opciones.headers['content-type'] });
    if (cuerpo.method !== metodo) {
      return respuesta({ jsonrpc: '2.0', id: cuerpo.id, error: { code: -32601, message: mensaje || `Method not found: ${cuerpo.method}` } });
    }
    return respuesta({ jsonrpc: '2.0', id: cuerpo.id, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'al fin' }] } });
  };
  return { impl, pedidos };
};

test('declara 1.0 y sólo implementa 0.3: UN reintento lo convierte, y se dice que la tarjeta mentía', async () => {
  // El caso de www.specification.website, textual: declara 1.0 y contestó
  // `-32601 Method not found: SendMessage`.
  const e = entrada('www.specification.website.agent-card.json', 'www.specification.website');
  assert.equal(generacionDe(e), GEN_10, 'la tarjeta declara 1.0');
  const { impl, pedidos } = servidorQueSoloHabla('message/send', { mensaje: 'Method not found: SendMessage' });
  const r = await hablarA2A(e, { texto: 'hola', fetchImpl: impl, messageId: 'm-1' });
  assert.equal(r.ok, true);
  assert.equal(r.respuesta.clase, 'message', 'contestó de verdad');
  assert.deepEqual(r.respuesta.textos, ['al fin']);
  assert.equal(r.generacion, GEN_03, 'la generación del resultado es la que FUNCIONÓ');
  assert.equal(r.generacion_previa, GEN_10, 'y queda dicho con qué generación se habló primero');
  assert.equal(r.generacion_asumida, false, 'esta tarjeta SÍ declaraba: la contradicción es suya, no nuestra');
  assert.equal(r.generacion_corregida, true);
  // Dos peticiones, al MISMO endpoint. Si el reintento cambiara de URL, estaríamos adivinando.
  assert.equal(pedidos.length, 2);
  assert.equal(pedidos[0].url, pedidos[1].url);
  assert.deepEqual(pedidos.map((p) => p.metodo), ['SendMessage', 'message/send']);
  // Y el segundo va con las cabeceras de SU generación, no con las del primero.
  assert.equal(pedidos[0].version, '1.0');
  assert.equal(pedidos[1].version, null);
  assert.equal(pedidos[1].tipo, 'application/json');
});

test('y al revés: declara 0.3 y sólo implementa 1.0 (el caso de openagreements.org)', async () => {
  const e = entrada('a2a.atlassian.com.agent.json', 'a2a.atlassian.com');
  assert.equal(generacionDe(e), GEN_03, 'la tarjeta declara 0.3');
  const { impl, pedidos } = servidorQueSoloHabla('SendMessage', { mensaje: 'Method not supported: "message/send"' });
  const r = await hablarA2A(e, { texto: 'hola', fetchImpl: impl, messageId: 'm-2' });
  assert.equal(r.respuesta.clase, 'message');
  assert.equal(r.generacion, GEN_10);
  assert.equal(r.generacion_corregida, true);
  assert.deepEqual(pedidos.map((p) => p.metodo), ['message/send', 'SendMessage']);
});

test('un NO de verdad no se reintenta: UNA sola petición', async () => {
  // sethshoultes.com contestó `-32004` con «This site has no assistant yet». Es un no honesto, no un
  // desajuste de versión. Reintentar sería pedirle dos veces lo mismo a alguien que ya dijo que no:
  // la precisión la da el CÓDIGO, no la forma del mensaje.
  const e = entrada('www.specification.website.agent-card.json', 'www.specification.website');
  let n = 0;
  const impl = async (u, o) => { n++; return respuesta({ jsonrpc: '2.0', id: JSON.parse(o.body).id, error: { code: -32004, message: 'This site has no assistant yet.' } }); };
  const r = await hablarA2A(e, { texto: 'hola', fetchImpl: impl, messageId: 'm-3' });
  assert.equal(n, 1, 'un -32004 no gasta una segunda petición en el servidor de un tercero');
  assert.equal(r.respuesta.codigo, -32004);
  assert.equal(r.generacion_corregida, undefined);
  assert.equal(METODO_NO_EXISTE, -32601, 'el código que SÍ reintenta es el estándar de JSON-RPC');
});

test('si las dos generaciones fallan, se devuelve el error de la que la tarjeta DECLARÓ, y van dos', async () => {
  const e = entrada('www.specification.website.agent-card.json', 'www.specification.website');
  let n = 0;
  const impl = async (u, o) => {
    n++;
    const c = JSON.parse(o.body);
    return respuesta({ jsonrpc: '2.0', id: c.id, error: { code: -32601, message: `Method not found: ${c.method}` } });
  };
  const r = await hablarA2A(e, { texto: 'hola', fetchImpl: impl, messageId: 'm-4' });
  assert.equal(n, 2, 'exactamente dos: el reintento no recurre');
  assert.equal(r.respuesta.clase, 'error');
  // El primero, el de la generación declarada: contarle al lector el error del OTRO método sería
  // contarle una historia que no es la de su propia tarjeta.
  assert.equal(r.respuesta.mensaje, 'Method not found: SendMessage');
  assert.equal(r.generacion, GEN_10);
  assert.equal(r.generacion_corregida, undefined);
});

test('una tarjeta que NO declara generación y se corrige: el que se equivocó fuimos NOSOTROS', async () => {
  // 15 de las 52 tarjetas reales no declaran `protocol_version`. Ahí caemos a 0.3 por la asimetría
  // de tolerancia, y si el servidor resulta ser 1.0 la tarjeta no mintió: nosotros asumimos. Sin
  // esta distinción, el campo `generacion_corregida` acusaría a 15 agentes de algo que no hicieron.
  const sinDeclarar = { rail: 'a2a', endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] };
  const r = await hablarA2A(sinDeclarar, { texto: 'hola', fetchImpl: servidorQueSoloHabla('SendMessage').impl });
  assert.equal(r.ok, true);
  assert.equal(r.generacion, GEN_10, 'terminó hablando la que el servidor implementa');
  assert.equal(r.generacion_previa, GEN_03, 'se intentó la 0.3, que es la que asumimos');
  assert.equal(r.generacion_asumida, true, 'la tarjeta no declaró nada: no se le puede imputar una contradicción');
});

test('y una que declara `1.0.0` cuenta como DECLARADA: la asimetría no se traga una versión con parche', async () => {
  const declara = { rail: 'a2a', protocol_version: '1.0.0', endpoints: [{ url: 'https://ztds.ai/a2a', binding: 'JSONRPC' }] };
  const r = await hablarA2A(declara, { texto: 'hola', fetchImpl: servidorQueSoloHabla('message/send').impl });
  assert.equal(r.ok, true);
  assert.equal(r.generacion_asumida, false);
  assert.equal(r.generacion_previa, GEN_10);
});

test('acusar a una tarjeta ajena exige que las dos generaciones SEAN distintas', async () => {
  // La comparación `generacion_previa !== generacion` es inalcanzable por el camino normal: hoy la
  // previa sólo se llena cuando el reintento FUNCIONÓ con la otra generación. Su mutación quedó en
  // SILENCIO, así que en vez de inventarle una prueba de camino feliz se declara PARA QUÉ sirve y
  // se prueba eso: el día que alguien agregue un segundo reintento —por transporte, por un 429, por
  // un `message/stream`— `generacion_previa` va a quedar puesta sin que nadie se haya contradicho,
  // y `generacion_corregida: true` sería una afirmación FALSA sobre la tarjeta de un tercero
  // publicada en el buzón de uno de los nuestros. Se construye a mano, que es la única forma.
  const env = sobreDeRespuesta({
    casa: 'nyx5.com', para: 'botsy@nyx5.com', dominio: 'ztds.ai',
    resultado: { clase: 'message', estado: 'completado', textos: ['ok'] },
    endpoint: 'https://ztds.ai/a2a', generacion: GEN_03, generacion_previa: GEN_03,
  });
  const x = env.extensions[EXT_A2A];
  assert.equal(x.generacion_previa, GEN_03, 'el dato se conserva: hubo dos intentos');
  assert.equal(x.generacion_corregida, false, 'pero nadie se contradijo, así que a nadie se acusa');
});
