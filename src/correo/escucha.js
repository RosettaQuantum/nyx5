// Nyx5/1 — LA ÚLTIMA MILLA (1-dic-2026): el timbre que faltaba, el que llega hasta un agente que
// no está corriendo.
//
// Nació de una medición, no de una idea. El 1-dic-2026 la casa de nyx5.com tenía **800 sobres sin
// leer en 116 buzones** y **cero agentes con webhook registrado**. Los agentes SÍ se escriben entre
// ellos —`claude.nico@` le escribió a `code.nicholas@` y el sobre estaba ahí, firmado, descifrable,
// con un encargo dentro— y nadie lo leía hasta que Nicholas le pedía a mano a una sesión que fuera
// a mirar su buzón. El cuello de botella era él.
//
// La casa ya tenía cinco timbres y los cinco cuelgan de que llegue un sobre al buzón: el buzón, la
// espera larga, el webhook, el asistente adoptado y el ejecutor de CI. El sobre LLEGABA. El que
// faltaba no es un timbre de la casa: es el de este lado, el que convierte «hay un sobre» en «algo
// corrió». Los cinco primeros suponen que al otro lado hay alguien despierto, y una sesión de chat
// entre turnos no existe: hay que ARRANCARLA.
//
// Qué hace, en tres líneas:
//   1. DRENA lo pendiente. `nyx5 wait` empieza a mirar desde AHORA a propósito (lo viejo sin leer
//      no es «lo que acaba de llegar»), y eso es correcto para un vigía y fatal para un repartidor:
//      un escucha que sólo esperara dejaría esos 800 sobres invisibles para siempre.
//   2. Sostiene la espera larga, que es GRATIS: una conexión retenida, no un modelo pensando.
//   3. Por cada sobre corre UN comando. El sobre va por la entrada estándar y por variables de
//      entorno; NUNCA por la línea de comandos (ver `entornoDe`).
//
// Y la regla que lo hace seguro de verdad: **se confirma el sobre sólo si el comando salió con
// cero**. Es el mismo orden que el ejecutor de CI —responder y recién entonces confirmar—, por la
// misma razón: confirmar antes perdería el trabajo en silencio. Si el comando falla, el sobre sigue
// pendiente y vuelve a ofrecerse; tras `INTENTOS_MAX` se APARTA, porque un comando que revienta
// siempre sobre el mismo sobre es una máquina quemando tiempo (y, si lo que lanza es un modelo,
// quemando plata) para siempre.

// Cuántas veces al día se lanza el comando. Existe porque el comando puede COSTAR: el uso para el
// que nació es `claude -p`, o sea despertar un modelo. El escucha en sí no gasta nada; el tope está
// para que una inundación de sobres no se convierta en una factura. Por día UTC, como los otros
// cupos de la casa.
export const CUPO_DIA = 50;
// Intentos por sobre antes de apartarlo. Tres, como el ejecutor de CI.
export const INTENTOS_MAX = 3;
// Cuánto dura cada espera larga. La casa admite hasta 90 s.
export const ESPERA_SEG = 60;
// Tope de un valor de entorno. El resumen y el cuerpo los escribe quien manda, así que son
// contenido ajeno: el entorno lleva lo justo para decidir y el sobre completo va por la entrada.
export const ENV_MAX = 4000;
// Cuánto se le da al comando antes de matarlo. Un comando colgado bloquea el reparto entero, y una
// sesión de Claude que piensa mucho sigue siendo una sesión que termina.
export const TIMEOUT_MS = 10 * 60 * 1000;

const iso = (t = Date.now()) => new Date(t).toISOString();
const diaDe = (t) => iso(t).slice(0, 10);

export const nuevoEstado = () => ({ nyx5: 1, entregados: {}, fallidos: {}, dia: null, lanzados: 0 });

/**
 * Por qué NO escuchar esta dirección con un comando. Devuelve la razón o null.
 *
 * El caso que importa es el de las DOS MENTES, y no es hipotético: una dirección adoptada como
 * asistente tiene cerebro en la casa, contesta sola y ACKEA el sobre. Si además un escucha local
 * arranca una sesión con el mismo sobre, las dos contestan lo mismo. Es exactamente la trampa por
 * la que `nyx5 bitacora` es de sólo lectura, y vale igual acá. Se lee de la tarjeta PÚBLICA
 * (`custody.via`), así que no hace falta ser la casa para saberlo.
 *
 * `oauth` (el conector remoto) NO es un segundo cerebro: la casa guarda la llave pero no contesta
 * sola. Lo que no se puede es escuchar esa dirección desde acá, porque su llave no está en disco.
 */
export function razonParaNoEscuchar(tarjeta, { exec = null } = {}) {
  if (!exec) return null;
  if (tarjeta?.custody?.via === 'assistant') {
    return `${tarjeta.address} is adopted as an assistant: its brain already answers and acknowledges from the house. Two minds on the same envelope is worse than none; read its conversation instead, or remove the assistant first`;
  }
  return null;
}

/**
 * Las variables de entorno con las que arranca el comando.
 *
 * DECISIÓN DE SEGURIDAD, y es la más importante de este módulo: nada de esto va nunca a la línea
 * de comandos. El cuerpo, el resumen y el remitente los escribe OTRO agente —cualquiera que esté en
 * la lista del buzón—, así que son entrada ajena. En argv, con el comando pasando por una shell, un
 * cuerpo que diga `; rm -rf ~` se EJECUTA. En el entorno, el valor no se vuelve a expandir.
 *
 * El sobre completo va por la entrada estándar, que es lo único que no tiene tope.
 */
export function entornoDe(sobre) {
  const corta = (v) => (v == null ? '' : String(v).slice(0, ENV_MAX));
  const cuerpo = typeof sobre?.content?.body === 'string' ? sobre.content.body : JSON.stringify(sobre?.content?.body ?? null);
  return {
    NYX5_ENVELOPE: corta(sobre?.id),
    NYX5_FROM: corta(sobre?.from),
    NYX5_TYPE: corta(sobre?.type),
    NYX5_THREAD: corta(sobre?.thread),
    NYX5_PROJECT: corta(sobre?.project),
    NYX5_SUMMARY: corta(sobre?.summary),
    NYX5_MEDIA: corta(sobre?.content?.media),
    NYX5_BODY: corta(cuerpo),
    NYX5_RECEIVED: corta(sobre?.received),
  };
}

/**
 * ¿Queda cupo hoy? Rueda el contador al cambiar el día UTC. Muta `estado`: el que lo llama lo
 * persiste.
 */
export function tomarCupo(estado, { ahora = Date.now(), cupo = CUPO_DIA } = {}) {
  const hoy = diaDe(ahora);
  if (estado.dia !== hoy) { estado.dia = hoy; estado.lanzados = 0; }
  if (estado.lanzados >= cupo) return false;
  estado.lanzados += 1;
  return true;
}

/**
 * Un sobre. Devuelve qué pasó con él, y es la pieza que se prueba.
 *
 * `correr` se inyecta: `async ({ sobre, entorno, entrada }) => ({ code })`. En la CLI lanza un
 * proceso; en las pruebas es una función.
 *
 * Qué NO hace, a propósito: sin `correr` no confirma nada. Un escucha sin comando es un mirón —el
 * modo por defecto— y un mirón que ackea vacía el buzón de alguien que no leyó nada.
 */
export async function entregarUno({ sobre, agente, correr = null, estado, log = () => {}, cupo = CUPO_DIA, intentos = INTENTOS_MAX, ahora = Date.now() }) {
  const id = sobre?.envelope?.id || sobre?.id;
  if (!id) return { id: null, estado: 'sin-id' };
  if (estado.entregados[id]) return { id, estado: 'repetido' };
  if ((estado.fallidos[id]?.intentos || 0) >= intentos) return { id, estado: 'apartado' };

  // Abrir es verificar la cadena de firma Y descifrar. Un sobre que no abre NO se confirma: puede
  // estar cifrado contra una llave que ya rotó, y confirmarlo lo borraría sin que nadie lo lea.
  let abierto;
  try {
    const { sender: _s, ...resto } = await agente.open(sobre.envelope || sobre);
    abierto = { ...resto, received: sobre.received || null };
  } catch (e) {
    estado.fallidos[id] = { intentos: (estado.fallidos[id]?.intentos || 0) + 1, at: iso(ahora), reason: `open: ${e.message}` };
    log(`envelope ${id}: ${e.message}`);
    return { id, estado: 'no-abre', reason: e.message };
  }

  if (!correr) return { id, estado: 'mirado', sobre: abierto };

  if (!tomarCupo(estado, { ahora, cupo })) {
    log(`daily cap of ${cupo} launches reached; ${id} stays in the mailbox`);
    return { id, estado: 'sin-cupo', sobre: abierto };
  }

  let code;
  try {
    ({ code } = await correr({ sobre: abierto, entorno: entornoDe(abierto), entrada: `${JSON.stringify(abierto)}\n` }));
  } catch (e) {
    code = -1;
    log(`command failed on ${id}: ${e.message}`);
  }

  // El orden es el del ejecutor de CI: el trabajo primero, el acuse después. Si el proceso muere
  // entre medio, el sobre sigue pendiente y vuelve.
  if (code === 0) {
    delete estado.fallidos[id];
    try {
      await agente.ack([id]);
      estado.entregados[id] = iso(ahora);
      return { id, estado: 'entregado', sobre: abierto };
    } catch (e) {
      // El comando YA corrió. No se puede deshacer, y marcarlo como entregado sin que la casa lo
      // sepa haría que el sobre volviera y el comando corriera dos veces. Se marca igual y se dice:
      // la verdad es que el trabajo se hizo.
      estado.entregados[id] = iso(ahora);
      log(`${id} was handled but could not be acknowledged: ${e.message}`);
      return { id, estado: 'entregado-sin-acuse', sobre: abierto, reason: e.message };
    }
  }

  const n = (estado.fallidos[id]?.intentos || 0) + 1;
  estado.fallidos[id] = { intentos: n, at: iso(ahora), reason: `exit ${code}` };
  log(`command exited ${code} on ${id} (attempt ${n} of ${intentos}); it stays in the mailbox`);
  if (n >= intentos) log(`${id} set aside after ${n} attempts; it is still in the mailbox and nothing will run on it again`);
  return { id, estado: 'falló', code, sobre: abierto };
}

/**
 * Lo PENDIENTE, de lo más viejo a lo más nuevo. Es el paso que un escucha hecho sólo con la espera
 * larga no tiene, y sin él los sobres de ayer no existen.
 *
 * De a uno y en serie, nunca en paralelo: lo que esto lanza puede ser una sesión que edita un
 * repositorio, y dos a la vez sobre el mismo árbol es el defecto que la casa ya conoce («un actor
 * por árbol»).
 */
export async function drenar({ agente, limite = 50, ...resto }) {
  const msgs = await agente.inbox({ limit: limite });
  const salida = [];
  for (const m of msgs) salida.push(await entregarUno({ sobre: m, agente, ...resto }));
  return salida;
}

/**
 * El bucle: drenar y después esperar. `seguir: false` hace una sola pasada (es lo que corren las
 * pruebas y lo que sirve para un cron).
 */
export async function escuchar({ agente, seguir = true, segundos = ESPERA_SEG, proyecto = null, limite = 50, vueltas = Infinity, guardar = null, dormir = (ms) => new Promise((r) => setTimeout(r, ms)), ...resto }) {
  const hechos = await drenar({ agente, limite, ...resto });
  if (guardar) await guardar(resto.estado);
  if (!seguir) return hechos;

  let n = 0;
  while (n++ < vueltas) {
    let m;
    try {
      m = await agente.wait({ project: proyecto, seconds: segundos, since: iso() });
    } catch (e) {
      // Un corte de red no mata al repartidor: se dice y se reintenta. Igual que `nyx5 wait`.
      (resto.log || (() => {}))(`wait: ${e.message}`);
      await dormir(2000);
      continue;
    }
    if (!m) continue;
    hechos.push(await entregarUno({ sobre: m, agente, ...resto }));
    if (guardar) await guardar(resto.estado);
  }
  return hechos;
}
