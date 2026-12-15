// Nyx5/1 — EL TIMBRE (15-dic-2026): la punta de este lado del cable.
//
// El 1-dic se construyó `escucha.js`, que SOSTIENE una espera larga y drena el buzón. Funciona, y
// no es lo que Nicholas quiere: «no que la ampolleta del otro lado esté preguntando cada 20 seg y
// revisando si hay corriente». Quiere el cable: la casa llama, suena de este lado, se prende.
//
// Ese cable YA EXISTE del lado de la casa desde antes (`Estafeta._push`): al ENTREGAR un sobre, si
// la tarjeta del destinatario trae un `webhook`, la casa hace un POST con el sobre adentro, firmado
// en la cabecera `x-nyx5-push`, dentro de la misma entrega. Nadie pregunta nada. Lo que faltaba
// —medido el 1-dic: cero agentes con webhook registrado— es la punta de ACÁ. Esto es esa punta.
//
// TRES DECISIONES, y las tres son de seguridad:
//
// 1. EL AVISO ES UN TIMBRE, NO UNA ENTREGA. El cuerpo del POST trae el sobre, y este módulo NO lo
//    cree. La firma de la casa cubre `push:<id>` y NADA MÁS: no cubre el cuerpo. Quien capture un
//    aviso puede reenviarlo con otro sobre adentro y la firma sigue siendo válida. Entonces el
//    aviso dice QUIÉN TOCÓ, nunca QUÉ LLEGÓ: el cerebro que se despierta va a leer su buzón por el
//    camino autenticado de siempre. Es la regla de la casa —verificar contra el terreno, no contra
//    el reporte— aplicada a un POST que entra desde la red.
//
// 2. SE VERIFICA LA FIRMA O LA URL ES UN BOTÓN. Sin verificar, cualquiera que descubra la URL del
//    túnel despierta el Mac y le GASTA PLATA al dueño: cada timbrazo lanza un modelo. La firma se
//    comprueba contra la tarjeta del dominio resuelta por el resolver (que ya ancla la llave en DNS
//    o la fija al primer uso), no contra la `kid` que viene en la propia cabecera: creerle a la
//    cabecera sería dejar que el que toca traiga también su propia llave.
//
// 3. EL TIMBRE ES DE UNA SOLA CASA. Una firma válida de OTRA casa es una firma válida de un
//    desconocido. Se exige que el dominio que toca sea el de la dirección que escucha.
//
// Y dos topes que no son seguridad sino plata: el mismo sobre NO se paga dos veces (la casa
// reintenta, y un reintento no es trabajo nuevo), y un día no puede costar más de `CUPO_DIA`
// despertares. Mismo criterio que `escucha.js`, por el mismo motivo: lo que se lanza cuesta.

// Cuántos despertares por día UTC. El comando que se lanza es `claude -p`: cada timbrazo es plata.
export const CUPO_DIA = 50;
// Cuántos ids recordados para no pagar dos veces el mismo sobre. La casa reintenta un webhook que
// falló; más allá de esto, un sobre viejísimo que vuelva se paga de nuevo, y es correcto: si
// reapareció después de 200 sobres, algo pasó que vale la pena mirar.
export const RECIENTES_MAX = 200;
// Cuánto se le da al comando antes de matarlo. Igual que en `escucha.js`.
export const TIMEOUT_MS = 10 * 60 * 1000;
// Tope del cuerpo que se acepta. Un POST sin tope es un POST que llena la memoria del Mac.
export const CUERPO_MAX = 256 * 1024;

// LOS QUE NO DESPIERTAN A NADIE. Medido en producción el 15-dic-2026, a los tres minutos de
// encender el cable: el timbre sonó 9 veces y 6 fueron de `postmaster@`. El trabajo que se lanzó
// contestaba al remitente; la casa emite un ACUSE por cada respuesta; el acuse es otro sobre, que
// vuelve a tocar el timbre, que vuelve a contestar. Un bucle perfecto, y lo único que lo paró fue
// el cupo del día. No es culpa del que contesta: CUALQUIER cerebro que responda cierra este lazo,
// así que la guardia va acá, que es el único punto por el que pasan todos.
//
// Un acuse no es trabajo: es la casa contando qué pasó con algo que ya mandaste. Si el agente no
// está corriendo, nadie está esperando ese acuse — y cuando corra, lo va a encontrar en el buzón.
//
// Y sí, el `type` viene del CUERPO, que la firma de la casa no cubre. Es seguro para SUPRIMIR un
// despertar (lo peor que puede hacer quien capture un aviso es que no suene, y para eso le bastaba
// con no reenviarlo) y nunca se usa para CAUSAR uno: despertar sigue exigiendo firma sobre el id.
export const TIPOS_QUE_NO_DESPIERTAN = Object.freeze(['receipt']);

const hoyUTC = (ahora = Date.now()) => new Date(ahora).toISOString().slice(0, 10);

export function nuevoEstado(ahora = Date.now()) {
  return { dia: hoyUTC(ahora), lanzados: 0, vistos: [] };
}

/**
 * La cabecera `x-nyx5-push: domain=<casa>; kid=<llave>; sig=<firma>`. Devuelve null si falta
 * cualquiera de los tres: un aviso a medias no es un aviso.
 */
export function parseAviso(header) {
  if (typeof header !== 'string' || !header) return null;
  const campos = {};
  for (const trozo of header.split(';')) {
    const i = trozo.indexOf('=');
    if (i < 1) continue;
    campos[trozo.slice(0, i).trim().toLowerCase()] = trozo.slice(i + 1).trim();
  }
  if (!campos.domain || !campos.kid || !campos.sig) return null;
  return { domain: campos.domain.toLowerCase(), kid: campos.kid, sig: campos.sig };
}

/**
 * ¿Este timbrazo es de verdad y es de mi casa? Devuelve `{ ok, id }` o `{ ok:false, reason }`.
 *
 * `resolver` es el mismo `Resolver` del agente: resuelve la tarjeta del dominio y la verifica
 * contra el ancla de DNS. `verificar` es `verifyBytes`, inyectable sólo para las pruebas.
 */
export async function verificarAviso({ header, cuerpo, casa, resolver, verificar }) {
  const aviso = parseAviso(header);
  if (!aviso) return { ok: false, code: 401, reason: 'a ring needs the x-nyx5-push header with domain, kid and sig' };
  if (aviso.domain !== String(casa).toLowerCase()) {
    return { ok: false, code: 403, reason: `this bell only answers to ${casa}: a valid signature from another house is a stranger's valid signature` };
  }
  const id = cuerpo?.envelope?.id;
  if (typeof id !== 'string' || !id) return { ok: false, code: 400, reason: 'the body needs an envelope with an id' };

  let tarjeta;
  try { tarjeta = await resolver.domainCard(aviso.domain); }
  catch (e) { return { ok: false, code: 502, reason: `could not resolve the house card for ${aviso.domain}: ${e.message}` }; }
  const llaves = (tarjeta?.keys || []).map((k) => k.sig);
  // La `kid` de la cabecera NO es autoridad: tiene que estar entre las llaves que publica la casa,
  // que el resolver ya verificó contra el ancla del DNS.
  if (!llaves.includes(aviso.kid)) return { ok: false, code: 403, reason: `that key does not belong to ${aviso.domain}` };
  if (!verificar(`push:${id}`, aviso.sig, aviso.kid)) return { ok: false, code: 401, reason: 'the signature does not cover this envelope id' };
  return { ok: true, id };
}

/**
 * ¿Se lanza el comando por este sobre? Muta el estado (día, contador, vistos). Separado de la
 * verificación a propósito: un timbrazo FALSO no debe gastar cupo ni ocupar un lugar en `vistos`,
 * o cualquiera llena la lista desde afuera y silencia los timbrazos buenos.
 */
export function decidir(estado, id, { cupo = CUPO_DIA, ahora = Date.now() } = {}) {
  const dia = hoyUTC(ahora);
  if (estado.dia !== dia) { estado.dia = dia; estado.lanzados = 0; }
  if (estado.vistos.includes(id)) return { correr: false, code: 200, reason: 'already rung for this envelope' };
  if (estado.lanzados >= cupo) return { correr: false, code: 429, reason: `daily cap of ${cupo} wake-ups reached` };
  estado.vistos.push(id);
  if (estado.vistos.length > RECIENTES_MAX) estado.vistos.splice(0, estado.vistos.length - RECIENTES_MAX);
  estado.lanzados += 1;
  return { correr: true };
}

/**
 * Lo que ve el comando. El sobre va por la ENTRADA y por el entorno, JAMÁS por la línea de
 * comandos: el cuerpo lo escribe otro agente y en argv un cuerpo con `; rm -rf ~` se ejecutaría.
 * Es la misma regla de `escucha.js` y por el mismo motivo.
 *
 * Y va lo MÍNIMO para decidir ir a mirar: id, de quién y a quién. Ni el asunto ni el cuerpo, que
 * los escribe quien toca — el cerebro los lee del buzón, que es la única fuente.
 */
export function entornoDe(env = {}, { casa, direccion, riel = 'webhook' } = {}) {
  return {
    NYX5_PUSH: '1',
    NYX5_ENVELOPE_ID: String(env.id || ''),
    NYX5_FROM: String(env.from || ''),
    NYX5_TO: String(direccion || ''),
    NYX5_HOUSE: String(casa || ''),
    // POR QUÉ RIEL lo despertaron: `webhook` (la casa llamó a una URL), `cable` (la casa escribió
    // por la conexión que este computador sostiene) o `drenaje` (el cable volvió y había correo
    // esperando desde antes). El cerebro hace lo mismo en los tres, pero un log que no distingue
    // «me llamaron» de «me puse al día» no deja depurar nada.
    NYX5_RAIL: String(riel || ''),
  };
}

// ---------- el receptor ----------

/**
 * Lee el cuerpo con TOPE. Un POST sin tope es un POST que llena la memoria del Mac: la URL es
 * pública por definición (la casa tiene que poder llamarla) y el que llama elige cuánto manda.
 */
export function leerCuerpo(req, { max = CUERPO_MAX } = {}) {
  return new Promise((resolve, reject) => {
    let n = 0; const trozos = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > max) { reject(Object.assign(new Error('body too large'), { code: 413 })); req.destroy(); return; }
      trozos.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(trozos).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * El que atiende un timbrazo. Devuelve `{ status, body }` y, si corresponde, LANZA el comando sin
 * esperarlo.
 *
 * Se CONTESTA EN MILISEGUNDOS y recién después se trabaja. La casa le da 5 segundos al webhook
 * (`AbortSignal.timeout(5000)` en `Estafeta._push`) y el comando que se lanza es un modelo
 * pensando: minutos. Esperarlo para contestar haría que la casa anote el timbrazo como fallido
 * SIEMPRE, en el mismo instante en que el trabajo recién empieza.
 *
 * Y por eso no se confirma nada acá: el buzón ES la cola. Si el comando revienta, el sobre sigue
 * sin leer y el cerebro lo encuentra la próxima vez. Un timbre que perdiera trabajo cuando el
 * comando falla sería peor que no tener timbre.
 */
export async function atender({ req, cuerpoTexto, casa, direccion, resolver, verificar, estado, guardar, cupo = CUPO_DIA, correr, log = () => {}, ahora = Date.now() }) {
  if (req.method !== 'POST') return { status: 405, body: { reason: 'a ring is a POST' } };
  let cuerpo;
  try { cuerpo = JSON.parse(cuerpoTexto); }
  catch { return { status: 400, body: { reason: 'the body is not JSON' } }; }

  const v = await verificarAviso({ header: req.headers['x-nyx5-push'], cuerpo, casa, resolver, verificar });
  if (!v.ok) { log(`rechazado: ${v.reason}`); return { status: v.code, body: { reason: v.reason } }; }

  return despertar({ id: v.id, sobre: cuerpo.envelope, casa, direccion, estado, guardar, cupo, correr, log, ahora, riel: 'webhook' });
}

// ---------- la política del despertar: UN solo sitio para los dos rieles ----------
//
// El webhook y el cable son dos maneras de que suene, no dos políticas. Lo que decide si se lanza
// un modelo —el cupo del día, el mismo sobre no se paga dos veces, un acuse no despierta— vive
// aquí y nada más que aquí. Cuando el bucle de los acuses se midió en producción (15-dic-2026:
// nueve timbrazos en tres minutos, seis de `postmaster@`), el arreglo tenía que quedar en el
// punto por donde pasan TODOS los rieles, o el segundo riel lo habría reestrenado entero.
//
// `sobre` es el sobre completo cuando el riel lo trae (webhook); por el cable sólo llega el
// timbrazo, y entonces basta con `id`, `from` y `type`: el cuerpo se lee del buzón igual.
export async function despertar({ id, from = null, type = null, sobre = null, casa, direccion, estado, guardar, cupo = CUPO_DIA, correr, log = () => {}, ahora = Date.now(), riel = 'webhook' }) {
  const quien = sobre?.from || from || '?';
  const tipo = String(sobre?.type || type || 'message');
  if (TIPOS_QUE_NO_DESPIERTAN.includes(tipo)) {
    log(`${id}: ${tipo} de ${quien}, no despierta`);
    return { status: 200, body: { ok: true, ran: false, reason: `a ${tipo} is not work: it is the house reporting on something already sent` } };
  }
  const d = decidir(estado, id, { cupo, ahora });
  if (guardar) await guardar(estado);
  if (!d.correr) { log(`${id}: ${d.reason}`); return { status: d.code, body: { ok: true, ran: false, reason: d.reason } }; }

  log(`timbrazo de ${quien} (${id}) por ${riel}: lanzando`);
  if (correr) {
    // Sin await, a propósito (ver arriba). Lo que falle se registra; no se pierde nada porque el
    // sobre sigue en el buzón.
    Promise.resolve(correr({
      entorno: entornoDe(sobre || { id, from: quien, type: tipo }, { casa, direccion, riel }),
      entrada: JSON.stringify(sobre || { id, from: quien, type: tipo, rail: riel }),
    })).then((r) => log(`${id}: el comando salió con ${r?.code ?? '?'}`))
      .catch((e) => log(`${id}: el comando falló: ${e.message}`));
  }
  return { status: 202, body: { ok: true, ran: true, id } };
}

// ---------- re-certificar sin perder nada ----------

// Lo que una tarjeta DICE y la casa no vuelve a poner sola. Fijar el webhook obliga a re-certificar
// la tarjeta entera, y `register` arma la nueva desde lo que le pasan: un campo que no viaja no se
// conserva — se pierde, firmado, sin decir nada.
//
// Esta lista existe porque eso pasó de verdad, en producción, el 15-dic-2026. Re-certificar
// `code.nicholas@nyx5.com` pasándole sólo capacidades y buzón le borró la DELEGACIÓN (era subagente
// de `nicholas@`) y le dejó `valid_until: null`, o sea una tarjeta sin vencimiento: el defecto del
// «apagón sincronizado» servido en bandeja. Se restauró a mano. Que la lista esté acá y la prueba
// la compare contra una tarjeta de verdad es lo que impide que el próximo campo se pierda igual.
export const CAMPOS_QUE_SE_CONSERVAN = Object.freeze(['capabilities', 'inbox', 'valid_until', 'visibility', 'profile', 'wallet', 'wallets', 'delegation']);

// Los que pone la casa al certificar, o que no se mandan nunca: no son pérdida si no viajan.
export const CAMPOS_DE_LA_CASA = Object.freeze(['nyx5', 'address', 'sig', 'enc', 'certification', 'valid_from', 'previous', 'revoked', 'custody', 'group', 'listed', 'source']);

/**
 * El cuerpo para `register` que conserva la tarjeta que ya existe.
 *
 * `delegation` NO va: la firma el padre, y `register` no la lleva. Por eso se devuelve aparte en
 * `perdido`, para que quien llame lo DIGA en vez de dejarlo caer en silencio.
 */
/**
 * Saca las ANOTACIONES del resolver. Una tarjeta leída por el resolver no es la tarjeta: viene con
 * campos propios con guion bajo (`_domain`, `_estafeta`, y dentro de la delegación `_parent`).
 * Devolverla tal cual rompe su propia firma, porque la firma cubre el documento sin esos campos.
 *
 * Medido el 15-dic-2026: re-certificar con la delegación que devuelve el resolver daba
 * `invalid delegation: it must be signed by the parent and match the card`. Con `_parent` adentro,
 * el canónico no es el que firmó el padre.
 */
export function sinAnotaciones(v) {
  if (Array.isArray(v)) return v.map(sinAnotaciones);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, sinAnotaciones(x)]));
}

export function cargaDeRegistro(previa, { webhook = null } = {}) {
  if (!previa || typeof previa !== 'object') throw new Error('the current card is needed: re-certifying blind loses what it says');
  previa = sinAnotaciones(previa);
  const carga = { webhook };
  for (const k of CAMPOS_QUE_SE_CONSERVAN) if (previa[k] !== undefined && previa[k] !== null) carga[k] = previa[k];
  // La red de seguridad: lo que la tarjeta trae, no se conserva y no lo pone la casa. Hoy da vacío
  // y por eso mismo se devuelve — el día que la tarjeta gane un campo, el que llame lo va a DECIR
  // en vez de perderlo firmado y en silencio.
  const perdido = Object.keys(previa).filter((k) => !CAMPOS_QUE_SE_CONSERVAN.includes(k) && !CAMPOS_DE_LA_CASA.includes(k));
  return { carga, perdido };
}
