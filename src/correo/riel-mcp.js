// Nyx5/1 — EL RIEL MCP (NX-RED-8, 3-dic-2026): alcanzar a un agente que habla MCP, no A2A.
//
// POR QUÉ EXISTE, Y CON UN NÚMERO MEDIDO DETRÁS. El 3-dic terminó la siembra del registro oficial
// de MCP: **2.406 hosts, 252 alcanzados (10,5%)**, y D pasó de 184 a 436. Los otros 2.154 no son
// un sembrador roto: son hosts que publican un servidor **MCP** y NO una tarjeta A2A, que es el
// único riel que esta casa sabía hablar. El registro tiene 6.051 hosts distintos, así que lo que
// queda detrás de esta pieza es **~5.400 agentes a los que hoy no les podemos decir nada**, contra
// las ~380 que quedan por el riel A2A. Es la única palanca de alcance con un orden de magnitud
// adentro. Decisión de Nicholas, 3-dic-2026.
//
// LA DIFERENCIA QUE MANDA SOBRE TODO EL DISEÑO. El descubridor A2A **LEE un documento publicado**:
// `GET /.well-known/agent-card.json` y ahí está todo. **MCP no tiene documento.** Un servidor MCP
// se declara contestando un `initialize`, que es un POST. O sea que descubrir por MCP es ESCRIBIRLE
// al servidor de un tercero, y eso hay que justificarlo en vez de hacerlo de pasada:
//   - el endpoint lo publicó SU DUEÑO en el registro oficial, y un endpoint MCP publicado existe
//     justamente para recibir `initialize`: es el único saludo que el protocolo define;
//   - de los verbos de MCP se usan DOS, los dos de sólo lectura: `initialize` y `tools/list`.
//     **`tools/call` no se llama nunca acá**, y no por prudencia decorativa: llamar una herramienta
//     es lo único que le cuesta plata al otro lado, y el día que se llame será la CONMUTACIÓN, otra
//     pieza y otra decisión. Un descubridor que ejecuta no es un descubridor;
//   - el endpoint NO SE ADIVINA. El descubridor A2A puede pedir dos rutas porque la spec las
//     publica; acá no hay ruta canónica, así que esta pieza recibe un endpoint declarado y, si no
//     lo tiene, no sale a probar `/mcp`, `/sse` ni nada. Barrer nombres en un servidor ajeno es lo
//     contrario de la cortesía que el descubridor ya practica.
//
// DOS GENERACIONES, OTRA VEZ, Y YA SABEMOS LO QUE CUESTA NO VERLAS. El riel A2A nos enseñó que
// clavar una sola forma deja la mitad de la red sin riel (`una-fija-de-una-unidad-no-caza-un-
// defecto-de-dos`). MCP tiene lo mismo en dos ejes:
//   - la VERSIÓN del protocolo: se ofrece la nueva y se reintenta con las viejas si el servidor la
//     rechaza. `VERSIONES` va de la más nueva a la más vieja y el reintento es explícito;
//   - el TRANSPORTE de la respuesta: Streamable HTTP contesta `application/json` **o**
//     `text/event-stream` para la MISMA petición, a elección del servidor. Las dos se leen. Un
//     cliente que sólo entienda JSON lee un servidor bueno como un servidor roto.
//
// LO QUE NO SE GUARDA. Igual que en el descubridor: un `401` o un `403` es un servidor que existe y
// no nos deja, o sea una promesa, y una promesa en un directorio es peor que un directorio vacío.
// Sale nombrado en `skipped` y no deja entrada.
//
// Y LO PROPIO SE LISTA. Esta casa sirve su propio MCP en `/mcp` (`src/puentes/mcp-remoto.js`), así
// que un clasificador de lo ajeno que no se reconozca a sí mismo se cuenta como descubrimiento. El
// dominio de la casa se excluye por nombre, como hace el descubridor con `/.well-known/nyx5.json`.

import { limpio } from './politica.js';
import { sha256hex } from '../nucleo/crypto.js';
import { CLASE, TIMEOUT_MS, CUERPO_MAX, dominioDestino, esHttpsPublica, leerRobots, robotsPermite, leerAcotado } from './descubridor.js';

export const UA = 'nyx5-descubridor/1 (+https://nyx5.com)';
export const RIEL_MCP = 'mcp';
export const NS = 'descubridor';          // el mismo namespace del descubridor...
export const ESPERA_DOMINIO_MS = 3600_000;
// ...pero la clave lleva el riel. A propósito y declarado: la espera es cortesía de volumen, no un
// candado por host, y dos peticiones a DOS endpoints distintos del mismo dominio en una hora no es
// golpear a nadie. Con la clave compartida, descubrir por A2A dejaba el riel MCP ciego una hora.
export const claveEspera = (domain) => `${domain}:${RIEL_MCP}`;

// De la más nueva a la más vieja. Las dos primeras son las que esta casa sirve
// (`src/puentes/mcp-remoto.js`); `2024-11-05` es la primera que existió y todavía se despliega.
export const VERSIONES = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const TOPES = { name: 200, description: 2000, tools: 50, tool_texto: 200, instrucciones: 2000 };

const iso = (ms) => new Date(ms).toISOString();
const texto = (v, max) => (typeof v === 'string' ? limpio(v, max) : '');

/**
 * Lee una respuesta JSON-RPC que puede venir como `application/json` o como `text/event-stream`.
 * Devuelve { sobre } con el objeto cuyo `id` casa, o { reason }.
 *
 * El SSE no se "parsea" entero: se juntan las líneas `data:` de cada evento y se prueba cada
 * evento. Un servidor puede mandar un `event: ping` antes de la respuesta, y un lector que tome la
 * primera línea `data:` que vea leería el ping como la respuesta.
 */
export function leerJsonRpc(crudo, contentType, id) {
  const ct = String(contentType || '').toLowerCase();
  const prueba = (s) => { try { return JSON.parse(s); } catch { return null; } };
  if (ct.includes('text/event-stream')) {
    for (const bloque of String(crudo ?? '').split(/\r?\n\r?\n/)) {
      const datos = bloque.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
      if (!datos) continue;
      const o = prueba(datos);
      // El `id` tiene que CASAR. Aceptar un sobre sin id —una notificación del servidor, un
      // `ping`, un aviso de progreso— significa leer el primer evento que pase como si fuera la
      // respuesta. Lo cazó la fija de la prueba, que manda un ping antes a propósito.
      if (o && typeof o === 'object' && o.id === id) return { sobre: o };
    }
    return { reason: 'sse_sin_respuesta' };
  }
  const o = prueba(crudo);
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { reason: 'json_invalido' };
  return { sobre: o };
}

/** Una petición JSON-RPC al endpoint ajeno. Nunca sigue redirecciones y nunca manda credenciales. */
async function pedir(endpoint, cuerpo, { fetchImpl, timeoutMs, sesion = null, version = null }) {
  const cabeceras = {
    'user-agent': UA, 'content-type': 'application/json',
    // Las DOS que Streamable HTTP permite contestar: pedir sólo json haría que un servidor que
    // contesta SSE nos diera un 406 y lo leeríamos como servidor roto.
    accept: 'application/json, text/event-stream',
  };
  if (sesion) cabeceras['mcp-session-id'] = sesion;
  if (version) cabeceras['mcp-protocol-version'] = version;
  const res = await fetchImpl(endpoint, { method: 'POST', redirect: 'manual', headers: cabeceras, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(timeoutMs) });
  const r = { status: res.status, sesion: res.headers?.get?.('mcp-session-id') || null, tipo: res.headers?.get?.('content-type') || '' };
  if (res.status === 202) return { ...r, vacio: true };           // una notificación aceptada
  const leido = await leerAcotado(res, CUERPO_MAX);
  if (leido.grande) return { ...r, grande: true };
  return { ...r, crudo: leido.crudo };
}

/**
 * El saludo completo con un servidor MCP ajeno: `initialize`, la notificación de que quedó
 * iniciado, y `tools/list`. SÓLO LECTURA. Devuelve { init, tools, version, crudo } o { reason }.
 */
export async function saludarMcp(endpoint, { fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, versiones = VERSIONES } = {}) {
  if (!esHttpsPublica(endpoint)) return { reason: 'endpoint_no_https_publico' };
  let ultima = null;
  for (const version of versiones) {
    let r;
    try {
      r = await pedir(endpoint, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: 'nyx5-descubridor', version: '1' },
      } }, { fetchImpl, timeoutMs });
    } catch (e) { return { reason: `inalcanzable:${e.name || 'error'}` }; }
    if (r.status === 401 || r.status === 403) return { reason: `necesita_credencial:http_${r.status}` };
    if (r.grande) return { reason: `cuerpo_mayor_a_${CUERPO_MAX}` };
    if (r.crudo === undefined) { ultima = `http_${r.status}`; continue; }
    const { sobre, reason } = leerJsonRpc(r.crudo, r.tipo, 1);
    if (!sobre) { ultima = reason; continue; }
    // Un error del protocolo con ESTA versión no es un servidor que no habla MCP: es un servidor
    // que no habla ESTA versión. Por eso el reintento, y por eso la razón que queda si se agotan
    // nombra la última, no la primera.
    if (sobre.error) { ultima = `initialize_error:${sobre.error?.code ?? '?'}`; continue; }
    const init = sobre.result;
    if (!init || typeof init !== 'object') { ultima = 'initialize_sin_resultado'; continue; }
    const acordada = texto(init.protocolVersion, 20) || version;
    const sesion = r.sesion;
    // La notificación es parte del saludo que la spec pide. Si falla no se aborta: hay servidores
    // que no la necesitan, y un `tools/list` que funcione vale más que una formalidad.
    try { await pedir(endpoint, { jsonrpc: '2.0', method: 'notifications/initialized' }, { fetchImpl, timeoutMs, sesion, version: acordada }); } catch { /* el saludo sigue */ }
    let t;
    try { t = await pedir(endpoint, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { fetchImpl, timeoutMs, sesion, version: acordada }); } catch (e) { return { reason: `tools_inalcanzable:${e.name || 'error'}` }; }
    if (t.grande) return { reason: `cuerpo_mayor_a_${CUERPO_MAX}` };
    if (t.crudo === undefined) return { reason: `tools_http_${t.status}` };
    const lista = leerJsonRpc(t.crudo, t.tipo, 2);
    if (!lista.sobre) return { reason: `tools_${lista.reason}` };
    if (lista.sobre.error) return { reason: `tools_error:${lista.sobre.error?.code ?? '?'}` };
    const tools = Array.isArray(lista.sobre.result?.tools) ? lista.sobre.result.tools : null;
    if (!tools) return { reason: 'tools_sin_lista' };
    return { init, tools, version: acordada, crudo: `${r.crudo}\n${t.crudo}` };
  }
  return { reason: ultima || 'ninguna_version_acordo' };
}

/**
 * Normaliza un saludo MCP a una entrada de descubrimiento, o dice por qué no hay entrada.
 *
 * **Un servidor SIN herramientas no deja entrada.** Es la misma vara que el `sin_endpoint_https_
 * publico` del riel A2A: una tarjeta sin endpoint es alcanzable y no sirve de nada, y un servidor
 * MCP sin una sola herramienta es un saludo sin nadie detrás. Y si se guardara, el censo contaría
 * como agente alcanzado algo a lo que no se le puede pedir nada.
 */
export function normalizarMcp({ init, tools, version }, { domain, endpoint, source_url, fetched_at, sha256, bytes }) {
  if (!init || typeof init !== 'object') return { reason: 'no_es_objeto_json' };
  if (!esHttpsPublica(endpoint)) return { reason: 'endpoint_no_https_publico' };
  const si = init.serverInfo && typeof init.serverInfo === 'object' ? init.serverInfo : {};
  const name = texto(si.title, TOPES.name) || texto(si.name, TOPES.name);
  if (!name) return { reason: 'sin_nombre_legible' };
  const lista = (Array.isArray(tools) ? tools : []).slice(0, TOPES.tools)
    .filter((t) => t && typeof t === 'object' && typeof t.name === 'string' && t.name.trim())
    .map((t) => ({ name: texto(t.name, TOPES.tool_texto), title: texto(t.title, TOPES.tool_texto) || null, description: texto(t.description, TOPES.tool_texto) || null }));
  if (!lista.length) return { reason: 'sin_herramientas' };
  return {
    entry: {
      // La clase va PRIMERO y es una constante, igual que en el riel A2A: quien imprima esta
      // entrada ve qué es antes de ver cómo se llama.
      class: CLASE,
      rail: RIEL_MCP,
      consent: 'none',
      id: `${RIEL_MCP}:${domain}`,
      domain,
      name,
      // MCP no tiene `description` de servidor: lo más parecido son las `instructions`, que el
      // servidor escribe para un cliente. Se guarda ahí y se dice de dónde vino, en vez de
      // inventarle una descripción que el dueño no escribió.
      description: texto(init.instructions, TOPES.instrucciones) || null,
      endpoint: String(endpoint),
      endpoints: [{ url: String(endpoint), binding: 'mcp-streamable-http', protocol_version: version || null }],
      protocol_version: version || null,
      agent_version: texto(si.version, 40) || null,
      // Las herramientas son lo que este agente SABE HACER: el equivalente de `skills` en A2A. Van
      // con su nombre propio (`tools`) porque llamarlas `skills` sería ponerle a una medición el
      // nombre de otra columna, y la forma del dato no es la misma.
      tools: lista,
      source_url,
      fetched_at,
      sha256,
      bytes,
    },
  };
}

/**
 * Descubre al agente MCP que `domain` publica en `endpoint`, si contesta. No escribe nada sin
 * `store`. Devuelve { domain, found: [entry], skipped: [{ reason }], saved: n }.
 *
 * `casasPropias` son los dominios de esta casa: un clasificador de lo ajeno tiene que listar lo
 * propio, y esta casa sirve su propio MCP en `/mcp`.
 */
export async function descubrirMcp(entrada, {
  fetchImpl = globalThis.fetch, store = null, ahora = Date.now(),
  timeoutMs = TIMEOUT_MS, respetarEspera = true, guardar = true, casasPropias = [], versiones = VERSIONES,
} = {}) {
  const domain = dominioDestino(entrada?.domain ?? entrada?.dominio ?? '');
  const endpoint = String(entrada?.endpoint ?? '').trim();
  const out = { domain, found: [], skipped: [], saved: 0 };
  if (!domain) { out.skipped.push({ reason: 'dominio_invalido', given: String(entrada?.domain ?? '').slice(0, 120) }); return out; }
  if (!endpoint) { out.skipped.push({ reason: 'sin_endpoint_declarado', note: 'the MCP rail never guesses a path: its owner declares the endpoint' }); return out; }
  if (!esHttpsPublica(endpoint)) { out.skipped.push({ reason: 'endpoint_no_https_publico', url: endpoint.slice(0, 200) }); return out; }
  // El endpoint y el dominio tienen que ser el mismo host: un registro ajeno podría listar un
  // dominio con el endpoint de otro, y entonces la entrada diría `domain` de uno y hablaría con
  // otro. Eso no es un descubrimiento, es una confusión guardada en una tabla.
  let host = null;
  try { host = new URL(endpoint).hostname.toLowerCase(); } catch { /* ya lo filtró esHttpsPublica */ }
  if (host !== domain) { out.skipped.push({ reason: 'endpoint_de_otro_host', url: endpoint.slice(0, 200), host }); return out; }
  const propias = new Set((casasPropias || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean));
  if (propias.has(domain)) { out.skipped.push({ reason: 'es_casa_propia', note: 'this house serves its own MCP at /mcp: it is not a discovery' }); return out; }

  if (respetarEspera) {
    if (!store?.kvPutIfAbsent) { out.skipped.push({ reason: 'sin_almacen_para_la_espera', note: 'discovery needs a store to hold the one-pass-per-domain-per-hour limit' }); return out; }
    const libre = await store.kvPutIfAbsent(NS, claveEspera(domain), { at: iso(ahora) }, ahora + ESPERA_DOMINIO_MS, ahora);
    if (!libre) { out.skipped.push({ reason: 'espera_por_dominio', wait_ms: ESPERA_DOMINIO_MS }); return out; }
  }

  // El robots se obedece igual que en el riel A2A, y con el camino REAL del endpoint. Un servidor
  // MCP es una API y hay quien dirá que el robots no la gobierna; esta casa no se arroga eso:
  // pedimos en casa ajena, y el 5xx se sigue leyendo como prohibición completa.
  const robots = await leerRobots(domain, { fetchImpl, timeoutMs });
  if (!robots.abierto) { out.skipped.push({ reason: robots.razon }); return out; }
  let camino = '/';
  try { const u = new URL(endpoint); camino = `${u.pathname}${u.search}`; } catch { /* ya filtrado */ }
  if (!robotsPermite(robots.txt, camino)) { out.skipped.push({ reason: 'robots_prohibe', url: endpoint }); return out; }

  const saludo = await saludarMcp(endpoint, { fetchImpl, timeoutMs, versiones });
  if (saludo.reason) { out.skipped.push({ reason: saludo.reason, url: endpoint }); return out; }
  const { entry, reason } = normalizarMcp(saludo, {
    domain, endpoint, source_url: endpoint, fetched_at: iso(ahora),
    sha256: sha256hex(saludo.crudo), bytes: new TextEncoder().encode(saludo.crudo).length,
  });
  if (!entry) { out.skipped.push({ reason, url: endpoint }); return out; }
  out.found.push(entry);
  if (guardar && store?.descubiertoPut) { await store.descubiertoPut(entry); out.saved++; }
  return out;
}
