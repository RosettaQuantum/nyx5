// Nyx5/1 — EL DESCUBRIDOR (NX-RED-1): bajar la tarjeta de un agente que NO está en Nyx5.
//
// POR QUÉ EXISTE. El censo de la red, medido el 2-dic-2026 contra la D1 de producción, dice
// R=171 registradas, V=141 vivas, I=16 indexadas, casas=2 (las dos nuestras) y **E=0 externas
// vivas**. Nadie de afuera. Visa no vale porque reclutó tarjetahabientes: vale porque liquida
// entre rieles ajenos. El equivalente aquí es que desde una dirección Nyx5 se alcance a un agente
// que no tiene dirección Nyx5. Este módulo es la PRIMERA MITAD: descubrirlos. Entregarles por su
// propio riel es otra pieza y no está aquí.
//
// LA FRONTERA, Y ES LA RAZÓN DE CASI TODO LO DEMÁS. Una descubierta NO es una registrada:
//   - una registrada probó que controla una llave y su tarjeta la CERTIFICA su dominio;
//   - una descubierta sólo publicó un documento en una ubicación que su dueño anuncia, y nunca
//     consintió nada nuestro.
// Por eso viven en otra tabla (`migrations/0012_descubiertos.sql` explica las tres razones), salen
// por otra ruta (`migrations/0012_descubiertos.sql`), y una entrada de descubrimiento NO TIENE los
// campos de una tarjeta Nyx5: no lleva `address`, ni `sig`, ni `enc`, ni `certification`. No hay
// forma de confundirla por omisión.
//
// EL TERRENO, MEDIDO, NO SUPUESTO (2-dic-2026). Se bajaron tres Agent Cards A2A reales y la spec
// publicada (a2a-protocol.org, versión liberada 1.0.0, §4.4.1 y §8.2). Lo que enseñaron:
//   - `https://agents.ml/.well-known/agent-card.json` → 200. Sin `protocolVersion` y sin `url`
//     de primer nivel; el endpoint vive en `supportedInterfaces[].url`.
//   - `https://www.specification.website/.well-known/agent-card.json` → 200, `protocolVersion`
//     `"1.0"`, también por `supportedInterfaces`.
//   - `https://a2a.atlassian.com/.well-known/agent-card.json` → **404**, y la MISMA tarjeta está
//     en `/.well-known/agent.json` → 200, con `protocolVersion: "0.3.0"`, `url` de primer nivel,
//     `additionalInterfaces` y `preferredTransport`.
// O sea: la ruta tiene DOS formas y el endpoint tiene DOS formas, y ninguna de las dos variantes
// es una rareza (Atlassian Rovo no es un juguete). Una fija de una unidad no caza un defecto de
// dos: si se clavara `supportedInterfaces`, Atlassian queda sin riel; si se clavara `url`, los
// otros dos quedan sin riel. Las tres tarjetas crudas están en `test/fixtures/a2a/` y las pruebas
// corren contra ellas, no contra un ejemplo inventado.
//
// CORTESÍA DE RED, porque pedimos a casas ajenas:
//   - sólo documentos que el dueño publica para ser leídos (`/.well-known/...`), nunca adivinando
//     nombres ni barriendo rangos: el descubridor recibe UN dominio concreto y mira ahí;
//   - `robots.txt` se respeta si lo hay, con las reglas del RFC 9309 (incluido que un 5xx se lee
//     como prohibición completa: si no podemos saber si nos dejan, no entramos);
//   - un User-Agent propio que dice quién llama y dónde preguntar;
//   - https y nada más, sin seguir redirecciones, con tope de cuerpo y de tiempo;
//   - **una pasada por dominio por hora**, contada en el almacén y no en memoria: en el borde las
//     instancias son efímeras, así que un marcador de instancia no topa nada.
//
// SÓLO SE GUARDA LO QUE SE ALCANZÓ. Una entrada exige respuesta 200, JSON que parsea, los campos
// que la propia spec declara obligatorios, y al menos un endpoint https público. Cualquier otra
// cosa NO deja entrada y la razón sale nombrada en `skipped`. Una entrada «existe pero no
// contesta» es una promesa, y una promesa en un directorio es peor que un directorio vacío.

import { limpio } from './politica.js';
import { sha256hex } from '../nucleo/crypto.js';

export const UA = 'nyx5-descubridor/1 (+https://nyx5.com)';
export const CLASE = 'descubierto';
export const RIEL_A2A = 'a2a';
export const NS = 'descubridor';                 // namespace del kv para la espera por dominio
export const ESPERA_DOMINIO_MS = 3600_000;       // una pasada por dominio por hora
export const CUERPO_MAX = 262_144;               // una tarjeta no es un archivo
export const TIMEOUT_MS = 10_000;

// Las dos rutas, en orden: primero la de la spec vigente (1.0, §8.2), después la que la v0.2.5
// registró y que sigue sirviendo despliegues reales. Se usa la PRIMERA que dé una entrada válida y
// ahí se para: dos peticiones donde alcanza una es un tercero pagando nuestra curiosidad.
export const RUTAS_A2A = ['/.well-known/agent-card.json', '/.well-known/agent.json'];
// La tarjeta de una CASA Nyx5. No se descubre una casa: se da de alta con `POST /index/houses`,
// que verifica la firma. Mirar esto primero es lo que evita que territorio registrado entre por
// la puerta del descubrimiento, que es justo la mezcla que esta pieza no se permite.
export const RUTA_NYX5 = '/.well-known/nyx5.json';
export const RUTA_ROBOTS = '/robots.txt';

// Los obligatorios de AgentCard según la spec 1.0 §4.4.1. `supportedInterfaces` NO está en esta
// lista A PROPÓSITO: es obligatorio en 1.0 y no existe en 0.3, donde el endpoint es `url`. Se
// exige lo que de verdad hace falta —que haya endpoint— y eso lo comprueba `interfacesDe`, que
// entiende las dos formas. Exigir el nombre del campo retendría una tarjeta buena de Atlassian.
export const CAMPOS_A2A = ['name', 'description', 'version', 'capabilities', 'defaultInputModes', 'defaultOutputModes', 'skills'];

// Topes de lo que se GUARDA y se PUBLICA. Una tarjeta de 256 KB con 4.000 habilidades es legal
// para su dueño y una fila monstruosa para nosotros, así que se recorta al normalizar.
export const TOPES = { name: 200, description: 2000, skills: 50, skill_texto: 200, tags: 20, tag: 60, endpoints: 10, modes: 20, modo: 120 };

const iso = (ms) => new Date(ms).toISOString();
// Igual que en verifica@: la petición sale de la casa, así que una URL hacia adentro convertiría a
// la casa en un diputado confundido. Y aquí hay una vuelta más: el endpoint de la tarjeta lo
// escribe su dueño y nosotros lo PUBLICAMOS, así que un endpoint privado se filtra al normalizar
// aunque nunca lo pidamos.
const HOST_PRIVADO = /^(localhost|.*\.localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|\[?f[cd][0-9a-f]{2}:.*|\[?fe80:.*|metadata\.google\.internal)$/i;
const NO_PUBLICOS = /\.(local|localhost|internal|test|example|invalid|onion|lan|home|corp|arpa)$/;

export const esHttpsPublica = (u) => {
  try {
    const x = new URL(String(u || ''));
    // El punto es parte de la lista: un nombre SIN punto es de la red de quien lo lea
    // (`https://intranet/a2a`, `https://router/`), así que ni se publica ni se pide. `localhost`
    // ya lo cazaba `HOST_PRIVADO`, pero cualquier otro nombre interno se colaba por el borde.
    const corchetes = x.hostname.startsWith('[');
    return x.protocol === 'https:' && (corchetes || x.hostname.includes('.'))
      && !HOST_PRIVADO.test(x.hostname) && !NO_PUBLICOS.test(`.${x.hostname}`)
      && !x.username && !x.password;
  } catch { return false; }
};

// ¿Es `x` un dominio público al que se le puede pedir su well-known? Devuelve el nombre
// normalizado o null. NO resuelve DNS y NO acepta esquema, camino, puerto ni credenciales.
//
// Dos cosas que NO hace, y cada una nació de un defecto medido en esta casa:
//   - NO quita diacríticos. `dominioValido` del medidor normaliza con NFD y los borra, así que
//     «sántander.cl» le sale `santander.cl`: otro dominio, en silencio. Aquí una letra fuera de
//     `[a-z0-9-]` hace que el nombre se RECHACE y se pida en punycode. Falla cerrado en vez de
//     sustituir.
//   - NO quita `www.`. `www.specification.website` y `specification.website` son hosts distintos
//     y pueden servir agentes distintos; hoy sirven el mismo, y eso no es una garantía de nadie.
export function dominioDestino(x) {
  const d = String(x ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!d || d.length > 253 || !d.includes('.')) return null;
  const labels = d.split('.');
  if (labels.length < 2) return null;
  for (const l of labels) if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) return null;
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(labels[labels.length - 1])) return null;
  if (NO_PUBLICOS.test(`.${d}`) || HOST_PRIVADO.test(d)) return null;
  return d;
}

// ---------- robots.txt (RFC 9309) ----------
// Se implementa lo que el RFC pide y nada más: grupos por `user-agent`, la regla de camino MÁS
// LARGA gana, `allow` gana el empate, `disallow:` vacío no prohíbe nada, y `*`/`$` en el camino.
const patronRuta = (p) => {
  // El camino del robots es un patrón, no una regex: se escapa todo lo que es literal y sólo
  // `*` (cualquier cosa) y un `$` final (fin de camino) mantienen su significado.
  const anclaFin = p.endsWith('$');
  const base = anclaFin ? p.slice(0, -1) : p;
  const esc = base.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}${anclaFin ? '$' : ''}`);
};

// ¿Nos nombra a nosotros el `user-agent` de un grupo? Exacto, o un prefijo que termine en un
// BORDE de nombre (`nyx5` sí, porque lo que sigue en el nuestro es un guion; `n` no).
//
// Por qué el borde y no un `startsWith` pelado, que es lo que hace medio mundo: el grupo que nos
// nombra MANDA sobre el `*`, también cuando es más permisivo. Con prefijo libre, un
// `User-agent: n` con `Allow: /` nos habilitaría a entrar donde el `*` dice `Disallow: /`, o sea
// una línea de otro nos daría permiso que su dueño no nos dio. Falla hacia obedecer al `*`.
const nosNombra = (valor, token) => valor === token || (token.startsWith(valor) && /[-_/.]/.test(token[valor.length] || ''));

export function robotsPermite(txt, ruta, ua = UA) {
  const token = String(ua).split('/')[0].toLowerCase();
  // Grupos: líneas `user-agent` consecutivas abren (o siguen abriendo) un grupo; la primera
  // regla lo cierra. Un `user-agent` después de una regla empieza un grupo nuevo.
  const grupos = [];
  let actual = null, esperandoReglas = false;
  for (const cruda of String(txt ?? '').split(/\r?\n/)) {
    const linea = cruda.replace(/#.*$/, '').trim();
    if (!linea) continue;
    const i = linea.indexOf(':');
    if (i < 0) continue;
    const campo = linea.slice(0, i).trim().toLowerCase();
    const valor = linea.slice(i + 1).trim();
    if (campo === 'user-agent') {
      if (!actual || esperandoReglas) { actual = { agentes: [], reglas: [] }; grupos.push(actual); esperandoReglas = false; }
      actual.agentes.push(valor.toLowerCase());
      continue;
    }
    if (campo !== 'allow' && campo !== 'disallow') continue;
    if (!actual) continue;                        // una regla sin grupo no manda sobre nadie
    esperandoReglas = true;
    actual.reglas.push({ permite: campo === 'allow', camino: valor });
  }
  // El grupo que manda: el `user-agent` más específico que nos nombre; si ninguno, el `*`.
  let elegido = null, mejor = -1;
  for (const g of grupos) {
    for (const a of g.agentes) {
      if (a === '*') { if (mejor < 0) { elegido = g; mejor = 0; } continue; }
      if (nosNombra(a, token) && a.length > mejor) { elegido = g; mejor = a.length; }
    }
  }
  if (!elegido) return true;                      // nadie habla de nosotros: se puede
  let veredicto = true, largo = -1;
  for (const r of elegido.reglas) {
    if (r.camino === '') continue;                // `disallow:` vacío no prohíbe nada (RFC 9309)
    let re;
    try { re = patronRuta(r.camino); } catch { continue; }
    if (!re.test(ruta)) continue;
    const n = r.camino.length;
    if (n > largo || (n === largo && r.permite)) { veredicto = r.permite; largo = n; }
  }
  return veredicto;
}

// RFC 9309 §2.3.1: 2xx se obedece, 4xx (no hay archivo) deja pasar todo, 5xx o una petición que no
// llega se leen como prohibición completa. Lo segundo es lo que hace que esto sea cortesía y no
// decoración: si no se puede saber si nos dejan, no se entra.
export async function leerRobots(dominio, { fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  try {
    const res = await fetchImpl(`https://${dominio}${RUTA_ROBOTS}`, { method: 'GET', redirect: 'manual', headers: { 'user-agent': UA, accept: 'text/plain' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 500) return { abierto: false, razon: `robots_${res.status}` };
    // 404, 403 y también un 3xx que no seguimos: el RFC manda tratar un robots.txt que no se
    // alcanza por redirecciones como «no disponible», que es la misma rama del 4xx. Declarado:
    // un sitio que sirva su robots.txt por 301 nos sale como sitio sin robots.txt.
    if (!res.ok) return { abierto: true, txt: '' };
    const r = await leerAcotado(res, CUERPO_MAX);
    // Un robots.txt más grande que el tope no se puede leer entero, así que no se puede saber si
    // nos dejan: misma rama que el 5xx.
    if (r.grande) return { abierto: false, razon: `robots_mayor_a_${CUERPO_MAX}` };
    return { abierto: true, txt: r.crudo };
  } catch (e) {
    return { abierto: false, razon: `robots_inalcanzable:${e.name || 'error'}` };
  }
}

// ---------- la tarjeta A2A -> una entrada de descubrimiento ----------
const texto = (v, max) => (typeof v === 'string' ? limpio(v, max) : '');
const lista = (v, max, largo) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max).map((x) => limpio(x, largo)).filter(Boolean) : []);

// Las DOS formas del endpoint, medidas en tarjetas reales. Se quedan sólo las https públicas:
// publicar un endpoint hacia adentro sería prestarle nuestra lista a quien quiera apuntar a una
// metadata de nube, y un `http://` sería prometer un riel que no protege nada.
export function interfacesDe(card) {
  const out = [];
  const mete = (url, binding, version) => {
    if (!esHttpsPublica(url) || out.some((o) => o.url === url)) return;
    out.push({ url: String(url), binding: texto(binding, 40) || null, protocol_version: texto(version, 20) || null });
  };
  // 1.0 (§4.4.1): supportedInterfaces[] = { url, protocolBinding, protocolVersion }
  if (Array.isArray(card?.supportedInterfaces)) for (const i of card.supportedInterfaces) if (i && typeof i === 'object') mete(i.url, i.protocolBinding ?? i.transport, i.protocolVersion);
  // 0.3: `url` de primer nivel + `preferredTransport`, y `additionalInterfaces[] = { url, transport }`
  if (typeof card?.url === 'string') mete(card.url, card.preferredTransport, card.protocolVersion);
  if (Array.isArray(card?.additionalInterfaces)) for (const i of card.additionalInterfaces) if (i && typeof i === 'object') mete(i.url, i.transport ?? i.protocolBinding, i.protocolVersion);
  return out.slice(0, TOPES.endpoints);
}

// Normaliza una tarjeta A2A a una entrada de descubrimiento, o dice por qué no hay entrada.
// Devuelve { entry } o { reason }.
export function normalizarA2A(card, { domain, source_url, fetched_at, sha256, bytes }) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return { reason: 'no_es_objeto_json' };
  const endpoints = interfacesDe(card);
  if (!endpoints.length) return { reason: 'sin_endpoint_https_publico' };
  const faltan = CAMPOS_A2A.filter((k) => card[k] === undefined || card[k] === null);
  if (faltan.length) return { reason: `faltan_campos:${faltan.join(',')}` };
  const name = texto(card.name, TOPES.name);
  if (!name) return { reason: 'sin_nombre_legible' };
  const skills = (Array.isArray(card.skills) ? card.skills : []).slice(0, TOPES.skills)
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({ id: texto(s.id, TOPES.skill_texto) || null, name: texto(s.name, TOPES.skill_texto) || null, tags: lista(s.tags, TOPES.tags, TOPES.tag) }));
  const prov = card.provider && typeof card.provider === 'object' && !Array.isArray(card.provider) ? card.provider : null;
  return {
    entry: {
      // La clase va PRIMERO y es una constante: quien imprima esta entrada la ve antes que el nombre.
      class: CLASE,
      rail: RIEL_A2A,
      // Nunca consintió nada nuestro. Está escrito en el dato, no sólo en la documentación.
      consent: 'none',
      id: `${RIEL_A2A}:${domain}`,
      domain,
      name,
      description: texto(card.description, TOPES.description) || null,
      // Por dónde se le habla. `endpoint` es el primero que la tarjeta ofrece; `endpoints` son todos.
      endpoint: endpoints[0].url,
      endpoints,
      protocol_version: texto(card.protocolVersion, 20) || endpoints[0].protocol_version || null,
      agent_version: texto(card.version, 40) || null,
      skills,
      accepts: lista(card.defaultInputModes, TOPES.modes, TOPES.modo),
      produces: lista(card.defaultOutputModes, TOPES.modes, TOPES.modo),
      provider: prov ? { organization: texto(prov.organization, TOPES.name) || null, url: esHttpsPublica(prov.url) ? String(prov.url) : null } : null,
      // De dónde se bajó, cuándo, y el hash de lo bajado: la entrada se puede auditar contra el
      // documento original sin creerle a este módulo.
      source_url,
      fetched_at,
      sha256,
      bytes,
    },
  };
}

// ---------- el descubrimiento ----------
// Lee hasta `CUERPO_MAX` bytes y CORTA LA DESCARGA ahí. No es un detalle de estilo: un
// `res.text()` pelado se traga lo que el otro lado quiera mandar, así que un dominio hostil tumba
// la casa con un cuerpo de un giga. `content-length` no sirve de guardia (lo escribe el mismo
// servidor y puede mentir o no venir): se cuenta lo que LLEGA, como `size` en verifica@.
//
// La misma lógica vive en `leerCuerpo` de `src/libro/verifica.js` y no está compartida a
// propósito: para compartirla hay que exportarla desde el árbitro de los escrows o mudarla a un
// módulo nuevo, y ninguna de las dos cosas se hace de pasada en esta pieza. Está declarado.
// Se EXPORTA desde el 3-dic-2026, cuando el riel MCP se volvió el tercer lector de cuerpos ajenos.
// Lo de arriba sigue valiendo para `verifica.js` —que vive en el Libro y no se muda de pasada— pero
// una TERCERA copia dentro de `src/correo/` ya no es una decisión declarada, es una copia.
export const leerAcotado = async (res, max) => {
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

const bajar = async (url, { fetchImpl, timeoutMs, accept = 'application/json' }) => {
  const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { 'user-agent': UA, accept }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return { status: res.status };
  return { status: res.status, ...(await leerAcotado(res, CUERPO_MAX)) };
};

/**
 * Descubre al agente que `dominio` publica, si lo publica. No escribe nada si no se pasa `store`.
 * Devuelve { domain, found: [entry], skipped: [{ reason, url? }], nyx5_house: boolean, saved: n }.
 */
export async function descubrirAgentes(dominio, {
  fetchImpl = globalThis.fetch, store = null, ahora = Date.now(),
  timeoutMs = TIMEOUT_MS, respetarEspera = true, guardar = true,
} = {}) {
  const domain = dominioDestino(dominio);
  if (!domain) return { domain: null, found: [], skipped: [{ reason: 'dominio_invalido', given: String(dominio ?? '').slice(0, 120) }], nyx5_house: false, saved: 0 };
  const out = { domain, found: [], skipped: [], nyx5_house: false, saved: 0 };

  // La espera se TOMA antes de trabajar, no después de que salga bien. Un dominio que falla es
  // justamente el que no hay que volver a golpear en un minuto, y `kvPutIfAbsent` es atómico: dos
  // isolates no consiguen la misma pasada.
  //
  // Y SIN ALMACÉN NO SE SALE A LA RED. Antes esto era `if (respetarEspera && store?.kvPutIfAbsent)`,
  // o sea que un llamador sin almacén se quedaba sin tope y podía golpear un dominio ajeno sin
  // freno — el límite dependía de que alguien se acordara de pasar el store. Apagarlo ahora exige
  // decirlo con el nombre (`respetarEspera: false`), que es lo que hacen las pruebas.
  if (respetarEspera) {
    if (!store?.kvPutIfAbsent) { out.skipped.push({ reason: 'sin_almacen_para_la_espera', note: 'discovery needs a store to hold the one-pass-per-domain-per-hour limit' }); return out; }
    const libre = await store.kvPutIfAbsent(NS, domain, { at: iso(ahora) }, ahora + ESPERA_DOMINIO_MS, ahora);
    if (!libre) { out.skipped.push({ reason: 'espera_por_dominio', wait_ms: ESPERA_DOMINIO_MS }); return out; }
  }

  const robots = await leerRobots(domain, { fetchImpl, timeoutMs });
  if (!robots.abierto) { out.skipped.push({ reason: robots.razon }); return out; }

  // ¿Es una casa Nyx5? Entonces no se descubre: se da de alta como casa y el índice la rastrea
  // verificando firmas. Mezclar las dos cosas es el error que esta pieza existe para no cometer.
  const rutaCasa = `https://${domain}${RUTA_NYX5}`;
  if (robotsPermite(robots.txt, RUTA_NYX5)) {
    try {
      const r = await bajar(rutaCasa, { fetchImpl, timeoutMs });
      if (r.crudo) {
        const casa = JSON.parse(r.crudo);
        if (casa && typeof casa === 'object' && casa.nyx5 === '1' && typeof casa.domain === 'string') {
          out.nyx5_house = true;
          out.skipped.push({ reason: 'es_casa_nyx5', url: rutaCasa, note: 'register it with POST /index/houses, which verifies the signature' });
          return out;
        }
      }
    } catch { /* no es una casa Nyx5: se sigue con A2A */ }
  }

  for (const ruta of RUTAS_A2A) {
    const url = `https://${domain}${ruta}`;
    if (!robotsPermite(robots.txt, ruta)) { out.skipped.push({ reason: 'robots_prohibe', url }); continue; }
    let r;
    try { r = await bajar(url, { fetchImpl, timeoutMs }); } catch (e) { out.skipped.push({ reason: `inalcanzable:${e.name || 'error'}`, url }); continue; }
    if (r.grande) { out.skipped.push({ reason: `cuerpo_mayor_a_${CUERPO_MAX}`, url }); continue; }
    if (r.crudo === undefined) { out.skipped.push({ reason: `http_${r.status}`, url }); continue; }
    let card;
    try { card = JSON.parse(r.crudo); } catch { out.skipped.push({ reason: 'json_invalido', url }); continue; }
    const { entry, reason } = normalizarA2A(card, {
      domain, source_url: url, fetched_at: iso(ahora),
      sha256: sha256hex(r.crudo), bytes: new TextEncoder().encode(r.crudo).length,
    });
    if (!entry) { out.skipped.push({ reason, url }); continue; }
    out.found.push(entry);
    if (guardar && store?.descubiertoPut) { await store.descubiertoPut(entry); out.saved++; }
    break;   // la primera ruta que sirve es la que vale: no se pide la otra por deporte
  }
  return out;
}
