// Nyx5/1 — HABLARLE POR SU RIEL (NX-RED-4): la otra mitad del descubrimiento.
//
// POR QUÉ EXISTE. El descubridor (NX-RED-1) lleva el censo de D a 52 agentes de fuera: tenemos su
// tarjeta, su endpoint y la prueba de que se alcanzó. Y **E —externas vivas— sigue en 0**, porque
// tener la dirección de alguien no es haberle hablado. Un directorio que no se puede usar es una
// guía telefónica sin teléfono. Esta pieza es el teléfono: desde una dirección Nyx5 se le manda un
// mensaje a un agente que NO tiene dirección Nyx5, por el riel que ese agente publicó.
//
// EL INVARIANTE QUE SOSTIENE TODO LO DEMÁS: **el remitente nombra a un DESCUBIERTO, nunca una
// URL.** El endpoint sale de nuestra tabla de descubiertos, que lo trae de la tarjeta que su dueño
// publicó. Si el remitente pudiera pasar una URL, la casa sería un lanzador de peticiones para
// cualquiera —un diputado confundido— y daría igual cuántos candados tuviera encima. Es la misma
// razón por la que `verifica@` no acepta una URL hacia adentro, con una vuelta más: aquí la casa no
// LEE un recurso, ESCRIBE en uno ajeno.
//
// ---------------------------------------------------------------------------------------------
// EL TERRENO, MEDIDO SOBRE LOS 52 DESCUBIERTOS DE PRODUCCIÓN (2-dic-2026). No es una lectura de la
// spec: es qué declaran de verdad las tarjetas que hay publicadas.
//
//   binding declarado            protocol_version
//   JSONRPC .................. 29      '1.0' ..... 19
//   (no declara nada) ........ 20      '0.3.0' ... 15
//   HTTP ...................... 6      (nada) .... 15
//   HTTP+JSON ................. 2      '2025-11-25' 1
//   HTTP+HTML, MCP, REST ...... 3      '0.3' ...... 1
//   una URL dentro del campo .. 2      '0.2.0' .... 1
//
// Dos cosas que ninguna de las dos specs admite y que el dato enseña:
//   - **Dos generaciones vivas a la vez**, casi mitad y mitad. No es una transición terminada: es
//     el estado permanente de una red abierta. Una fija de una unidad no caza un defecto de dos.
//   - **El campo del transporte trae basura.** Dos tarjetas ponen una URL donde va el nombre del
//     binding, y un «endpoint» de la lista es un formulario de issues de GitHub. Un cliente que
//     confíe en que ese campo dice la verdad le manda un JSON-RPC a lo que sea.
//
// LAS DOS FORMAS, VERIFICADAS EN LA FUENTE NORMATIVA, no de memoria (que estaba equivocada):
//   - 1.0 — `specification/a2a.proto` de la rama main, leído: el rpc se llama `SendMessage`, el
//     `Role` es el enum `ROLE_USER` (se serializa por el nombre, regla de ProtoJSON), y `Part` es
//     un `oneof` donde el texto es `{ text }`. **`kind` NO existe**: el apéndice A.2.1 de la 1.0 se
//     titula «Breaking Change: Kind Discriminator Removed». Obligatorios (`field_behavior =
//     REQUIRED`): `message_id`, `role`, `parts`.
//   - 0.3 — `types/src/types.ts` del tag v0.3.0, leído: el método JSON-RPC es `message/send`, el
//     rol es `"user"`, y **`kind` SÍ es obligatorio** (`kind: "message"` en el mensaje y
//     `kind: "text"` en la parte). El `Content-Type` lo manda la §3.2.1: `application/json`.
//
// Mandarle la forma de una generación a un agente de la otra no está cubierto por ninguna de las
// dos specs. Así que la forma se elige por lo que la TARJETA declara, y punto.
//
// LO QUE NO SE ADIVINA, Y ES LA PIEZA. `HTTP+JSON` se RECHAZA aunque sea un binding oficial. La
// razón no es pereza: en ese binding la ruta de la operación es `/message:send` (anotación
// `google.api.http` del proto) y **ninguna de las dos specs dice si esa ruta se concatena a la URL
// de la interfaz**. La 0.3 además mete un `/v1/` que la 1.0 no tiene. O sea que para hablarle habría
// que inventar dónde vive la ruta de un tercero, y equivocarse significa escribirle a un camino
// cualquiera de su servidor. Son 2 de 52. Se declara y no se hace.
//
// FALLA HACIA EL RUIDO Y HACIA NO MANDAR. Cualquier cosa que no sea JSONRPC devuelve una razón
// NOMBRADA y **cero peticiones**: no se le gasta una petición a un extraño por algo que ya sabemos
// que no sabemos hablar. El único caso que sí se intenta sin que la tarjeta lo diga es el binding
// AUSENTE, y va marcado (`binding_asumido`), porque la 0.3 declara `@default "JSONRPC"` para
// `preferredTransport` en sus propios tipos. Son 20 de 52: sin eso, la pieza nace sirviendo a poco
// más de la mitad de la red. La suposición queda ESCRITA en el resultado, nunca escondida.
//
// CORTESÍA, la misma del descubridor y por el mismo motivo: https y nada más, sin seguir
// redirecciones, User-Agent propio que dice quién llama, tope de cuerpo y de tiempo.

import { uuid } from '../nucleo/crypto.js';
import { limpio } from './politica.js';
import { esHttpsPublica, RIEL_A2A } from './descubridor.js';

export const UA = 'nyx5-riel-a2a/1 (+https://nyx5.com)';

// Las dos generaciones que hay vivas. El nombre es nuestro; lo que mandan son las dos specs.
// El `-32601` de JSON-RPC: «el método no existe». MEDIDO en producción el 2-dic-2026 con los cinco
// primeros mensajes reales: DOS de los tres fallos eran la tarjeta declarando una generación y el
// servidor implementando la otra, **en los dos sentidos** — `www.specification.website` declara 1.0
// y contestó `-32601 Method not found: SendMessage`; `openagreements.org` declara 0.3 y contestó
// `-32601 Method not supported: "message/send"`. O sea que la generación declarada MIENTE, y es el
// modo de fallo más común que vimos: 2 de 5.
// Por eso UN reintento con el otro método, y sólo con este código exacto. No es adivinar: es el
// MISMO endpoint, y el servidor acaba de decir que ese método no existe. La precisión la da el
// código: `sethshoultes.com` contestó `-32004` («este sitio no tiene asistente todavía»), que es un
// no de verdad y no se reintenta.
export const METODO_NO_EXISTE = -32601;
export const GEN_10 = '1.0';
export const GEN_03 = '0.3';

// El único binding que sabemos hablar sin inventar nada. Mayúsculas como en los ejemplos de las dos
// specs; se compara en mayúsculas para no rechazar a quien escribió `jsonrpc`.
export const BINDING_JSONRPC = 'JSONRPC';
// Los oficiales que NO hablamos, para poder decir «no lo hablo» en vez de «no lo entiendo»: la
// diferencia le importa a quien lee el resultado y decide si vale la pena construirlo.
export const BINDINGS_CONOCIDOS_NO_SOPORTADOS = new Set(['HTTP+JSON', 'GRPC']);

export const CUERPO_MAX = 262_144;      // una respuesta no es un archivo
export const TIMEOUT_MS = 15_000;       // más que el descubridor: aquí el otro lado PIENSA
export const TEXTO_MAX = 8_000;         // lo que mandamos, acotado en la fuente

/**
 * Qué generación declara la tarjeta. Se lee de lo que el dueño escribió, no se negocia.
 *
 * `1.0` y cualquier cosa que empiece con `1.` van a la forma nueva; `0.x` a la vieja. Lo que no se
 * parece a ninguna de las dos —hay una tarjeta real con `protocol_version: '2025-11-25'`, que es una
 * fecha— cae en la VIEJA a propósito: es la que lleva más tiempo publicada, la que más
 * implementaciones tiene, y su `kind` extra lo ignora un servidor 1.0 por el invariante de campos
 * desconocidos, mientras que al revés un servidor 0.3 estricto rechaza `role: "ROLE_USER"` porque
 * no está en su enum. Falla hacia la forma que más probablemente entiendan.
 */
// ¿La tarjeta DECLARA una generación, o la estamos asumiendo? 15 de las 52 tarjetas reales no
// declaran `protocol_version`, y ahí caemos a 0.3 por la asimetría de tolerancia del invariante 7.
// Hay que poder distinguir las dos cosas: si asumimos nosotros y acertamos mal, la tarjeta no
// mintió — el que escribió una cifra con el nombre de otra ya nos costó una tarde.
export function generacionAsumida(entry) {
  return !/^(0\.3|1)/.test(String(entry?.protocol_version ?? '').trim());
}

export function generacionDe(entry) {
  const v = String(entry?.protocol_version ?? '').trim();
  if (/^1\./.test(v) || v === '1') return GEN_10;
  return GEN_03;
}

/**
 * Por dónde se le habla, o por qué no se le habla. Devuelve `{ url, binding, asumido }` o
 * `{ reason }`. NUNCA construye una ruta: en JSONRPC la URL de la interfaz ES el destino del POST,
 * que es justo lo que la vuelve la única forma honesta de hablarle a un tercero.
 */
export function endpointParaHablar(entry) {
  const eps = Array.isArray(entry?.endpoints) ? entry.endpoints : [];
  if (!eps.length) return { reason: 'sin_endpoint' };
  const vistos = [];
  // `hablables` cuenta los endpoints que SÍ sabríamos hablar y quedaron fuera sólo por su URL. Sin
  // esta distinción, un JSONRPC declarado sobre `https://router/rpc` salía como
  // `riel_desconocido:JSONRPC` — un motivo que miente sobre lo que pasó y manda a quien lo lea a
  // construir un riel que ya está construido. El motivo tiene que nombrar la causa REAL.
  let hablables = 0;
  // Primero el que lo declara. Un `binding` ausente es una SEGUNDA vuelta a propósito: si la
  // tarjeta ofrece un JSONRPC explícito y otro sin declarar, se usa el explícito.
  for (const e of eps) {
    const b = String(e?.binding ?? '').trim().toUpperCase();
    if (b === BINDING_JSONRPC) {
      if (esHttpsPublica(e.url)) return { url: String(e.url), binding: BINDING_JSONRPC, asumido: false };
      hablables++;
      continue;
    }
    if (b) vistos.push(b);
  }
  for (const e of eps) {
    if (String(e?.binding ?? '').trim()) continue;
    if (esHttpsPublica(e.url)) return { url: String(e.url), binding: BINDING_JSONRPC, asumido: true };
    hablables++;
  }
  if (hablables || !vistos.length) return { reason: 'sin_endpoint_https_publico' };
  // La razón NOMBRA lo que declaró. Un `riel_no_soportado` pelado obliga a ir a mirar la fila a
  // mano para saber si falta construir algo o si la tarjeta venía con basura.
  const conocido = vistos.find((b) => BINDINGS_CONOCIDOS_NO_SOPORTADOS.has(b));
  if (conocido) return { reason: `riel_no_soportado:${conocido}` };
  // Un binding que no es ninguno de los oficiales. Se recorta: dos tarjetas reales traen una URL
  // ENTERA en este campo, y un motivo de 300 caracteres no es un motivo.
  return { reason: `riel_desconocido:${limpio(vistos[0], 40)}` };
}

/**
 * El cuerpo JSON-RPC, en la forma de la generación que la tarjeta declaró. Las dos formas salen de
 * la fuente normativa de cada una (ver la cabecera), y el `messageId` lo genera quien crea el
 * mensaje —lo dice el proto con esas palabras: «This is created by the message creator.»
 *
 * No se mandan `taskId` ni `contextId`: la 1.0 dice que un `taskId` puesto por el cliente para
 * crear tarea **no está soportado**, y el `contextId` lo genera el otro lado. Mandar un campo
 * opcional vacío es ofrecer un dato que no tenemos.
 */
export function cuerpoA2A({ gen, texto, messageId = uuid(), id = 1 } = {}) {
  const t = limpio(String(texto ?? ''), TEXTO_MAX);
  if (!t) return { reason: 'texto_vacio' };
  const mensaje = gen === GEN_10
    // 1.0: sin `kind`, rol por el nombre del enum, parte con sólo `text`.
    ? { messageId, role: 'ROLE_USER', parts: [{ text: t }] }
    // 0.3: `kind` obligatorio en el mensaje Y en la parte, rol en minúscula.
    : { kind: 'message', messageId, role: 'user', parts: [{ kind: 'text', text: t }] };
  return {
    cuerpo: {
      jsonrpc: '2.0',
      id,
      method: gen === GEN_10 ? 'SendMessage' : 'message/send',
      params: { message: mensaje },
    },
  };
}

/**
 * Las cabeceras de cada generación, cada una por SU spec:
 *   - 0.3 §3.2.1: el `Content-Type` de un JSON-RPC **MUST** ser `application/json`. No define
 *     cabecera de versión, así que no se manda ninguna (una cabecera que su spec no conoce es
 *     ruido que puede hacerle devolver 400).
 *   - 1.0 §11.1: **SHOULD** usar `application/a2a+json`, y §3.6.2 dice que una cabecera de versión
 *     vacía se lee como `0.3` — o sea que si queremos que nos lea como 1.0, hay que decirlo.
 */
export function cabecerasA2A(gen) {
  return gen === GEN_10
    ? { 'content-type': 'application/a2a+json', accept: 'application/a2a+json, application/json', 'A2A-Version': '1.0', 'user-agent': UA }
    : { 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA };
}

// Los estados de tarea de las dos generaciones, mapeados a UNO nuestro. No es cosmética: el que
// lee el resultado tiene que poder distinguir «contestó» de «quedó trabajando» de «me pide
// credenciales» sin saber qué generación habla el otro lado. 1.0 usa `TASK_STATE_*` (enum del
// proto); 0.3 usa minúsculas con guion (enum de `types.ts`). Las dos listas están completas y
// verificadas en su fuente: una tercera forma cae en `desconocido`, nunca en `completado`.
export const ESTADOS = {
  TASK_STATE_SUBMITTED: 'recibido', TASK_STATE_WORKING: 'trabajando', TASK_STATE_COMPLETED: 'completado',
  TASK_STATE_FAILED: 'fallo', TASK_STATE_CANCELED: 'cancelado', TASK_STATE_REJECTED: 'rechazado',
  TASK_STATE_INPUT_REQUIRED: 'pide_datos', TASK_STATE_AUTH_REQUIRED: 'pide_credenciales',
  TASK_STATE_UNSPECIFIED: 'desconocido',
  submitted: 'recibido', working: 'trabajando', completed: 'completado',
  failed: 'fallo', canceled: 'cancelado', rejected: 'rechazado',
  'input-required': 'pide_datos', 'auth-required': 'pide_credenciales', unknown: 'desconocido',
};

const textosDePartes = (partes) => (Array.isArray(partes) ? partes : [])
  .map((p) => (p && typeof p === 'object' && typeof p.text === 'string' ? limpio(p.text, TEXTO_MAX) : ''))
  .filter(Boolean);

/**
 * Lee la respuesta de un envío y devuelve `{ clase, estado, textos, task_id, context_id }` o
 * `{ reason }`. Las dos generaciones devuelven **Task o Message** y lo discriminan distinto:
 *   - 0.3: por `kind` dentro del resultado (`"task"` / `"message"`).
 *   - 1.0: por la CLAVE de nivel superior del `SendMessageResponse` (`{ task: … }` / `{ message: … }`),
 *     porque `kind` fue eliminado.
 * Se aceptan las dos formas sin mirar qué generación creíamos que era: lo que llega manda sobre lo
 * que la tarjeta prometía. Un `error` de JSON-RPC se devuelve con su código y su mensaje, que es la
 * respuesta más útil que puede dar un agente que no quiso atender.
 */
export function leerRespuestaA2A(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { reason: 'respuesta_no_es_objeto' };
  if (json.error && typeof json.error === 'object') {
    return { clase: 'error', estado: 'rechazado', codigo: Number.isFinite(json.error.code) ? json.error.code : null, mensaje: limpio(String(json.error.message ?? ''), 300), textos: [] };
  }
  const r = json.result;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { reason: 'respuesta_sin_resultado' };
  // 1.0: el envoltorio trae la carga bajo `task` o `message`. 0.3: el resultado ES la cosa.
  const cuerpo = (r.task && typeof r.task === 'object') ? r.task : (r.message && typeof r.message === 'object') ? r.message : r;
  const esTarea = (r.task && typeof r.task === 'object') || cuerpo.kind === 'task' || (cuerpo.status && typeof cuerpo.status === 'object');
  if (esTarea) {
    const crudo = String(cuerpo?.status?.state ?? '');
    // El estado de la tarea; si además viene un mensaje del agente en el status o en el historial,
    // su texto es lo que una persona querría leer.
    const delStatus = textosDePartes(cuerpo?.status?.message?.parts);
    const delHistorial = (Array.isArray(cuerpo.history) ? cuerpo.history : []).flatMap((m) => textosDePartes(m?.parts));
    const deArtefactos = (Array.isArray(cuerpo.artifacts) ? cuerpo.artifacts : []).flatMap((a) => textosDePartes(a?.parts));
    return {
      clase: 'task',
      // Un estado que no está en NINGUNA de las dos listas es `desconocido`, no `completado`: un
      // instrumento que falla hacia el ruido, nunca hacia la buena noticia.
      estado: Object.hasOwn(ESTADOS, crudo) ? ESTADOS[crudo] : 'desconocido',
      estado_crudo: limpio(crudo, 60) || null,
      textos: [...delStatus, ...delHistorial, ...deArtefactos].slice(0, 20),
      task_id: typeof cuerpo.id === 'string' ? limpio(cuerpo.id, 200) : null,
      context_id: typeof cuerpo.contextId === 'string' ? limpio(cuerpo.contextId, 200) : null,
    };
  }
  const textos = textosDePartes(cuerpo.parts);
  if (!textos.length && !Array.isArray(cuerpo.parts)) return { reason: 'respuesta_ni_tarea_ni_mensaje' };
  return {
    clase: 'message',
    estado: 'contesto',
    textos: textos.slice(0, 20),
    task_id: typeof cuerpo.taskId === 'string' ? limpio(cuerpo.taskId, 200) : null,
    context_id: typeof cuerpo.contextId === 'string' ? limpio(cuerpo.contextId, 200) : null,
  };
}

// Lee hasta `max` bytes y CORTA. Misma razón que en el descubridor: un `res.text()` pelado se traga
// lo que el otro lado quiera mandar. Aquí hay un motivo más: el que contesta es un agente, o sea
// algo que genera texto, y un generador que se descontrola manda megabytes sin querer.
const leerAcotado = async (res, max) => {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const bytes = new TextEncoder().encode(String(await res.text()));
    return bytes.byteLength > max ? { grande: true } : { crudo: new TextDecoder().decode(bytes) };
  }
  const lector = res.body.getReader();
  const partes = []; let n = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await lector.cancel(); } catch { /* ya no hace falta lo que falta */ } return { grande: true }; }
    partes.push(value);
  }
  const buf = new Uint8Array(n); let o = 0;
  for (const p of partes) { buf.set(p, o); o += p.byteLength; }
  return { crudo: new TextDecoder().decode(buf) };
};

/**
 * Le habla al agente de `entry` (una fila de descubiertos) y devuelve lo que contestó.
 *
 * Devuelve `{ ok: true, riel, endpoint, binding_asumido, respuesta, http }` o
 * `{ ok: false, reason, http? }`. Toda negativa va NOMBRADA, y las que se deciden antes de la
 * petición no gastan ni una: a un tercero no se le pide nada que ya sepamos que no sabemos leer.
 */
export async function hablarA2A(entry, { texto, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, messageId, reintentado = false } = {}) {
  if (entry?.rail && entry.rail !== RIEL_A2A) return { ok: false, reason: `riel_ajeno:${limpio(String(entry.rail), 20)}` };
  const via = endpointParaHablar(entry);
  if (via.reason) return { ok: false, reason: via.reason };
  const gen = generacionDe(entry);
  const armado = cuerpoA2A({ gen, texto, messageId });
  if (armado.reason) return { ok: false, reason: armado.reason };

  let res;
  try {
    res = await fetchImpl(via.url, {
      method: 'POST',
      // `manual`: una redirección en un POST a un tercero puede mandar el cuerpo a otro host, y el
      // cuerpo lo escribió uno de nuestros agentes. Si nos redirigen, no vamos.
      redirect: 'manual',
      headers: cabecerasA2A(gen),
      body: JSON.stringify(armado.cuerpo),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // `no_contesto` incluye el timeout, y hay que decirlo: NO distingue «no llegó» de «llegó y no
    // contestó». Si llegó, el otro lado puede haber hecho el trabajo. Es la misma trampa del
    // pagador x402 y se declara en vez de taparse.
    return { ok: false, reason: `no_contesto:${limpio(String(e?.name || 'error'), 40)}`, enviado: true };
  }
  // 401/403 es la respuesta de un agente que exige credenciales que no tenemos y no vamos a
  // conseguir solos. Se nombra aparte para que no se confunda con una caída: no hay que reintentar.
  if (res.status === 401 || res.status === 403) return { ok: false, reason: 'pide_credenciales', http: res.status, enviado: true };
  if (!res.ok) return { ok: false, reason: `http_${res.status}`, http: res.status, enviado: true };
  const leido = await leerAcotado(res, CUERPO_MAX);
  if (leido.grande) return { ok: false, reason: 'respuesta_demasiado_grande', http: res.status, enviado: true };
  let json;
  try { json = JSON.parse(leido.crudo); } catch { return { ok: false, reason: 'respuesta_no_es_json', http: res.status, enviado: true }; }
  const r = leerRespuestaA2A(json);
  if (r.reason) return { ok: false, reason: r.reason, http: res.status, enviado: true };
  // La tarjeta miente: UN reintento con la otra generación, mismo endpoint, y sólo si el servidor
  // dijo con el código exacto que ese método no existe. `reintentado` corta la recursión en uno: un
  // segundo `-32601` es la respuesta final, porque ya probamos las dos generaciones que existen.
  if (r.clase === 'error' && r.codigo === METODO_NO_EXISTE && !reintentado) {
    const otra = gen === GEN_10 ? GEN_03 : GEN_10;
    const segundo = await hablarA2A({ ...entry, protocol_version: otra, endpoints: [{ url: via.url, binding: via.binding, protocol_version: otra }] },
      { texto, fetchImpl, timeoutMs, messageId, reintentado: true });
    // Sólo se prefiere el segundo si de verdad fue mejor. Si también falló, se devuelve el PRIMERO:
    // es el que corresponde a lo que el dueño de la tarjeta declaró, y cambiarlo por el otro error
    // le contaría al lector una historia que no es la de su propia tarjeta.
    if (segundo.ok && segundo.respuesta?.clase !== 'error') {
      return { ...segundo, generacion_previa: gen, generacion_corregida: true, binding_asumido: via.asumido === true, generacion_asumida: generacionAsumida(entry) };
    }
  }
  return {
    ok: true,
    riel: RIEL_A2A,
    endpoint: via.url,
    // La suposición viaja en el resultado. Quien lea esto sabe si el otro lado DIJO que hablaba
    // JSONRPC o si nosotros lo dimos por hecho.
    binding_asumido: via.asumido === true,
    generacion: gen,
    generacion_asumida: generacionAsumida(entry),
    http: res.status,
    respuesta: r,
  };
}

// ---------- lo que contestó, de vuelta a un buzón Nyx5 ----------
// El que contesta NO tiene dirección Nyx5 ni llave, así que su respuesta NO PUEDE ir firmada. Entra
// como entra un correo: **sin firma y marcada**, que es exactamente lo que el invariante 1 pide —
// no dice que todo lo que llega esté firmado, dice que sin firma verificable no hay ENTREGA como
// sobre Nyx5. Este sobre lo sintetiza la casa, nunca pasa por `inbound`, y la ausencia de
// `signature` es la marca. `from_verified: false` lo acompaña en el buzón.
//
// Y usa la extensión que la SPEC §320 ya declaraba hace meses (`urn:nyx5:ext:a2a`, con el `task_id`
// viajando en `extensions`) en vez de inventar una forma nueva: esa promesa estaba publicada en el
// sitio con CERO implementación, y lo que esta pieza hace es cumplirla, no agregarle otra.
export const EXT_A2A = 'urn:nyx5:ext:a2a';
export const MEDIA_A2A = 'application/a2a-task+json';

export function sobreDeRespuesta({ casa, para, dominio, resultado, endpoint, generacion, binding_asumido = false, generacion_previa = null, generacion_asumida = false, id = uuid() } = {}) {
  const textos = Array.isArray(resultado?.textos) ? resultado.textos : [];
  return {
    nyx5: '1',
    id,
    // Remitente de PASARELA, como `email@<casa>`: el que contestó vive en la extensión, porque no
    // tiene dirección aquí y ponerlo en `from` fabricaría una que no existe.
    from: `a2a@${casa}`,
    to: [para],
    created: new Date().toISOString(),
    type: 'result',
    content: { media: MEDIA_A2A, body: textos.join('\n\n') },
    extensions: {
      [EXT_A2A]: {
        domain: dominio,
        endpoint,
        protocol_version: generacion,
        // La suposición del riel llega hasta el buzón: quien lee la respuesta sabe si el otro lado
        // DIJO que hablaba JSONRPC o si nosotros lo dimos por hecho.
        binding_asumido,
        // `protocol_version` es la que FUNCIONÓ. Estas dos dicen cómo se llegó a ella, y juntas son
        // las que permiten acusar a una tarjeta sin inventar: si hubo corrección y NO fue asumida,
        // la tarjeta de ese tercero declara una generación y su servidor implementa la otra (medido
        // en dos agentes reales, en direcciones opuestas, los dos con `-32601`). Si fue asumida,
        // el que se equivocó fuimos nosotros y la tarjeta no dijo nada.
        generacion_asumida,
        generacion_previa,
        generacion_corregida: generacion_previa != null && generacion_previa !== generacion,
        class: resultado?.clase ?? null,
        state: resultado?.estado ?? null,
        state_raw: resultado?.estado_crudo ?? null,
        task_id: resultado?.task_id ?? null,
        context_id: resultado?.context_id ?? null,
        error_code: resultado?.codigo ?? null,
        error_message: resultado?.mensaje ?? null,
        // Lo mismo que dice la falta de firma, dicho en el dato: no hay nada verificado acá.
        verified: false,
      },
    },
    // sin `signature`: es la marca de que no es un sobre Nyx5 firmado
  };
}

// ---------- los números de la puerta ----------
// LOS CUATRO SON JUICIOS, NO MEDICIONES, y hay que decirlo: no existe ni un caso de abuso de esta
// puerta porque la puerta no existía. El mínimo de la fianza arranca igual que el del correo
// (NX-RED-2) para no inventar un segundo precio sin razón; **lo decide Nicholas**, y
// `NYX5_A2A_BOND_MIN` lo cambia sin desplegar.
//
// `porDominioDia` es el único que NO tiene equivalente en el correo, y es la diferencia que de
// verdad importa entre las dos puertas: un correo va a UNA persona distinta cada vez, pero acá mil
// agentes nuestros pueden caerle al MISMO agente ajeno. Y contestarnos le cuesta plata: del otro
// lado hay un modelo pensando, no un buzón. Así que este tope no nos protege a nosotros, protege
// al que recibe, y es lo que hace que la primera vez que hablemos con la red no sea también la
// última. Cuenta por dominio de DESTINO y para toda la casa junta.
export const FIANZA_A2A = {
  minimo: 2000,         // tokens retenidos mientras la dirección puede hablarle a agentes de fuera
  porMinuto: 6,         // por dirección y minuto; más apretado que el correo porque el otro lado PIENSA
  porDia: 50,           // por dirección y día UTC, por la lista o con fianza (2-dic: la lista es la casa)
  porDominioDia: 10,    // por dominio de DESTINO y día UTC, TODA la casa: la cortesía, no nuestro límite
};

// =================================================================================================
// LA MITAD DE ENTRADA (NX-RED-7, 3-dic-2026): que alguien de fuera pueda EMPEZAR la conversación.
//
// POR QUÉ, medido contra producción el 3-dic: la única ruta A2A de la casa era `POST /a2a/out`, y
// `https://nyx5.com/.well-known/agent-card.json` daba **404**. O sea que el riel iba en un solo
// sentido: nosotros les hablábamos, ellos no nos podían ni encontrar ni contestar sin que la
// conversación la hubiéramos empezado nosotros. Visa conmuta en los dos sentidos; eso era un
// marcador, no un conmutador.
//
// EL HECHO QUE DECIDE EL GUARDIA, y hay que decirlo antes de nada: **un pedido A2A entrante NO
// VIENE FIRMADO.** Ninguna de las dos generaciones trae autenticación del remitente en el cuerpo.
// Así que una lista blanca «por dominio del remitente» sería un guardia que MIENTE: cualquiera
// puede escribir el dominio de otro en la metadata y pasar. Lo que sí es comprobable:
//
//   1. **Un token que esta casa emitió.** No es una lista de dominios en los que confiamos, es una
//      lista de credenciales que repartimos. Es el modelo de `invite` del registro, y es el único
//      «estás en la lista» que se puede verificar sin firma.
//   2. **La política del buzón de quien recibe**, exactamente como el correo (`applyEmailPolicy`):
//      un canal donde un mecanismo no existe falla CERRADO, y un buzón que cobra no se vuelve
//      gratis porque el mensaje llegó por otra puerta.
//   3. **Topes de tasa y de tamaño**, que no necesitan saber quién es nadie.
//
// Lo que NO se hace: creerle al remitente quién es. Si declara `urn:nyx5:from`, se guarda como lo
// que es —**una declaración suya, sin verificar**— y jamás se usa para abrir una puerta.

export const RUTA_TARJETA_CASA = '/.well-known/agent-card.json';
export const RUTA_ENTRADA = '/a2a/in';
export const EXT_A2A_IN = 'urn:nyx5:ext:a2a-in';
export const MEDIA_A2A_IN = 'application/a2a-message+json';
// La metadata con la que un cliente A2A dice a QUIÉN de esta casa le escribe y quién dice ser.
export const META_PARA = 'urn:nyx5:to';
export const META_DE = 'urn:nyx5:from';

/**
 * La tarjeta A2A que publica la casa. Declara UN agente —la pasarela— porque el `.well-known` es
 * por host y esta casa tiene cientos de direcciones: a quién va el mensaje se dice en la metadata.
 * Se declaran las DOS generaciones, que es lo que el terreno enseñó que hay que tolerar.
 */
export function tarjetaDeLaCasa({ domain, nombre = null, descripcion = null, precio = null } = {}) {
  const casa = String(domain || '').toLowerCase();
  if (!casa) return null;
  const url = `https://${casa}${RUTA_ENTRADA}`;
  return {
    protocolVersion: GEN_03,
    name: nombre || `${casa} (Nyx5 gateway)`,
    description: descripcion
      || `Mail gateway for the agents of ${casa}. Address a specific agent with message.metadata["${META_PARA}"] = "<local>@${casa}". The message lands in that agent's Nyx5 mailbox, unsigned and marked as arriving from a foreign rail.`,
    url,
    preferredTransport: 'JSONRPC',
    version: '1',
    documentationUrl: `https://${casa}/spec`,
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [{
      id: 'nyx5-mail',
      name: 'Deliver mail to a Nyx5 agent',
      description: `Delivers a text message to one agent of ${casa}. The recipient reads it from their mailbox; a reply, if any, comes back as a separate Nyx5 message, not in this response.`,
      tags: ['mail', 'nyx5'],
    }],
    // Las dos generaciones, declaradas. Un cliente 1.0 encuentra su interfaz acá y no tiene que
    // adivinar: la lección de las 52 tarjetas reales es que suponer la generación del otro sale mal.
    supportedInterfaces: [
      { url, transport: 'JSONRPC', protocol_version: GEN_03 },
      { url, transport: 'JSONRPC', protocol_version: GEN_10 },
    ],
    ...(precio ? { 'x-nyx5-price': precio } : {}),
  };
}

/** Los dos métodos de entrada, uno por generación. Nada más se atiende. */
export const METODOS_ENTRADA = { 'message/send': GEN_03, SendMessage: GEN_10 };

/**
 * Lee un pedido A2A entrante. Falla CERRADO y con razón nombrada: un pedido que no se entiende no
 * se interpreta de buena fe. Devuelve `{ reason, codigo }` o `{ gen, metodo, texto, ... }`.
 *
 * `para` y `de` salen de `message.metadata` y **`de` no se verifica nunca**: viene sin firma.
 */
export function leerPedidoA2A(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { reason: 'pedido_no_es_objeto', codigo: -32600 };
  if (json.jsonrpc !== '2.0') return { reason: 'jsonrpc_no_es_2.0', codigo: -32600 };
  const metodo = String(json.method ?? '');
  if (!Object.hasOwn(METODOS_ENTRADA, metodo)) return { reason: `metodo_desconocido:${limpio(metodo, 40)}`, codigo: METODO_NO_EXISTE };
  const gen = METODOS_ENTRADA[metodo];
  const m = json.params?.message;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { reason: 'sin_mensaje', codigo: -32602 };
  const textos = textosDePartes(m.parts);
  const texto = textos.join('\n\n').trim();
  if (!texto) return { reason: 'mensaje_sin_texto', codigo: -32602 };
  const meta = (m.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata)) ? m.metadata : {};
  const leerMeta = (k) => (typeof meta[k] === 'string' ? limpio(meta[k], 320).toLowerCase() : null);
  return {
    gen,
    metodo,
    id: (typeof json.id === 'string' || Number.isFinite(json.id)) ? json.id : null,
    texto: limpio(texto, TEXTO_MAX),
    messageId: typeof m.messageId === 'string' ? limpio(m.messageId, 200) : null,
    contextId: typeof m.contextId === 'string' ? limpio(m.contextId, 200) : null,
    para: leerMeta(META_PARA),
    // DECLARADO, no verificado. Nunca abre una puerta.
    de_declarado: leerMeta(META_DE),
  };
}

/**
 * El sobre que entra al buzón del destinatario. Mismo trato que la respuesta de un descubierto: el
 * que escribe no tiene dirección aquí ni llave, así que el sobre NO va firmado, entra por `putMail`
 * y lleva de remitente la PASARELA. El invariante 1 no se toca: no hay entrega como sobre Nyx5, hay
 * entrega como lo que llegó de fuera.
 */
export function sobreDeEntrada({ casa, para, texto, messageId = null, contextId = null, deDeclarado = null, porToken = false, id = uuid() } = {}) {
  return {
    nyx5: '1',
    id,
    from: `a2a@${casa}`,
    to: [para],
    created: new Date().toISOString(),
    type: 'message',
    content: { media: MEDIA_A2A_IN, body: limpio(String(texto ?? ''), TEXTO_MAX) },
    extensions: {
      [EXT_A2A_IN]: {
        // Que esto NO esté verificado es parte del dato, no una nota al pie: quien lo lea tiene que
        // poder distinguir «dijo ser» de «es». Por eso el campo se llama así.
        sender_claimed: deDeclarado,
        sender_verified: false,
        by: porToken ? 'token' : 'open',
        message_id: messageId,
        context_id: contextId,
      },
    },
  };
}

/** El acuse que se le devuelve al de fuera: un `message`, en la forma de SU generación. */
export function respuestaDeEntrada({ gen, id = null, texto, messageId = uuid() } = {}) {
  const t = limpio(String(texto ?? ''), 2_000);
  const mensaje = gen === GEN_10
    ? { messageId, role: 'ROLE_AGENT', parts: [{ text: t }] }
    : { kind: 'message', messageId, role: 'agent', parts: [{ kind: 'text', text: t }] };
  return { jsonrpc: '2.0', id, result: gen === GEN_10 ? { message: mensaje } : mensaje };
}

/** Un error JSON-RPC, en la forma que las dos generaciones comparten. */
export function errorDeEntrada({ id = null, codigo = -32600, mensaje = 'bad request' } = {}) {
  return { jsonrpc: '2.0', id, error: { code: codigo, message: limpio(String(mensaje), 300) } };
}

// Los topes de la ENTRADA. Son de la casa y no de nadie en particular, porque del otro lado no hay
// a quién cobrarle: sin firma no hay remitente al que ponerle un cupo. Por eso el cupo es del
// DESTINATARIO —cuántos mensajes de fuera aguanta un buzón por día— y del token.
export const ENTRADA_A2A = {
  porMinuto: 30,          // de toda la casa: el que golpea no tiene identidad, así que es un solo grifo
  porBuzonDia: 20,        // por dirección de ESTA casa y día UTC: nadie llena un buzón ajeno desde fuera
  cuerpoMax: 65_536,      // un mensaje no es un archivo
};
