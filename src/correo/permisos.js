// Nyx5/1 — PERFILES DE PERMISO (1-dic-2026): el alcance de un delegado por VERBO y por PROYECTO.
//
// Es el punto 4 del diseño de autorizaciones que Nicholas aprobó el 1-dic (§5.2: «cantidad de
// permisos: mínimos y por verbo»). Hasta hoy el alcance de un delegado tenía tres campos —`types`
// (tipos de sobre), `to_domains` (a qué dominios escribe) y `cap` (tope de gasto)— más
// `messages_only`. Eso distingue un mensaje de una tarea y no distingue «puede TOMAR un encargo»
// de «puede CERRARLO», que es justamente la frontera que separa a quien hace de quien aprueba.
//
// Dos campos nuevos y cuatro perfiles armados:
//   - `ops`:      qué VERBOS puede ejercer. Vocabulario CERRADO.
//   - `projects`: en qué PROYECTOS. Sólo sobre encargos (ver abajo por qué).
//
// TRES decisiones que hay que entender antes de tocar esto:
//
// 1. **Ausente NO es vacío.** Un alcance sin `ops` no restringe nada: es lo que tienen las 146
//    tarjetas que ya existen, y ponerles un perfil por defecto habría dejado sin poder trabajar a
//    medio equipo de un día para otro. `ops: []` sí restringe, y lo dice todo: cero verbos. La
//    misma forma que ya tienen `types` y `to_domains`.
//
// 2. **El vocabulario es CERRADO**, como `ALCANCE_MANDATO` en el Libro y por la misma razón: en
//    autoridad, ignorar lo desconocido autoriza MÁS de lo que el que firma quiso. Un `ops`
//    con `encargo:aprobar` (que no existe) se rechaza NOMBRÁNDOLO, en vez de guardarse firmado y
//    no hacer nada — que es exactamente el defecto del mandato con `max_per_charge` del 9-sep.
//
// 3. **El gasto nunca viene en un perfil.** Ninguno de los cuatro incluye `libro:gastar`: se
//    agrega a mano y siempre con `cap`. Decisión de Nicholas, §5.2.

import { parseAddress } from './resolver.js';

// Los verbos. `encargo:*` son el trabajo interno (sin dinero); `libro:gastar` es el Libro.
export const OPS = Object.freeze(['encargo:crear', 'encargo:tomar', 'encargo:entregar', 'encargo:cerrar', 'libro:gastar']);

// Cada paso de un encargo, mapeado a UN verbo. La tabla es explícita y total a propósito: con un
// `.get()` sobre un vocabulario cerrado, un paso nuevo que nadie mapeara quedaría sin permiso que
// pedirle, o sea permitido para todos sin que nadie lo decidiera.
//
// Por qué se agrupan así:
//   - `rendirse` va con `entregar`: son las dos formas que tiene QUIEN HACE de devolver el encargo.
//   - `devolver`, `rechazar` y `cancelar` van con `cerrar`: son el VEREDICTO de quien pidió. Es lo
//     que hace que el perfil «verificador» pueda aprobar o devolver y no pueda ejecutar.
export const OP_DE_PASO = Object.freeze({
  crear: 'encargo:crear',
  tomar: 'encargo:tomar',
  entregar: 'encargo:entregar',
  rendirse: 'encargo:entregar',
  cerrar: 'encargo:cerrar',
  devolver: 'encargo:cerrar',
  rechazar: 'encargo:cerrar',
  cancelar: 'encargo:cerrar',
  // Una señal no es un paso: no mueve el estado ni decide nada, es decir «estoy en esto» o «me
  // falta un dato». Pedirle un verbo dejaría muda a una parte que sí es parte.
  senalar: null,
  signal: null,
});

// Los cuatro perfiles de §5.2, tal cual los aprobó Nicholas. Son PUNTOS DE PARTIDA: lo que se
// guarda en la tarjeta es el `scope` resultante, no el nombre del perfil (un nombre guardado
// cambiaría de significado el día que alguien edite esta tabla, y las tarjetas ya firmadas
// pasarían a decir otra cosa).
export const PERFILES = Object.freeze({
  // Escribir y leer. Nada de trabajo: ni tomar ni cerrar.
  'solo-mensajes': Object.freeze({ messages_only: true, ops: Object.freeze([]) }),
  // Toma y entrega. No cierra lo que entregó: eso es del que pidió.
  ejecutor: Object.freeze({ ops: Object.freeze(['encargo:tomar', 'encargo:entregar']) }),
  // Crea y reparte, y cierra lo suyo. No ejecuta.
  coordinador: Object.freeze({ ops: Object.freeze(['encargo:crear', 'encargo:cerrar']) }),
  // Aprueba o devuelve. No crea ni ejecuta.
  verificador: Object.freeze({ ops: Object.freeze(['encargo:cerrar']) }),
});

export const ALCANCE_CLAVES = Object.freeze(['types', 'to_domains', 'cap', 'messages_only', 'ops', 'projects']);

const PROYECTO_MAX = 40;
const OPS_MAX = OPS.length;
const PROJECTS_MAX = 20;

/**
 * El perfil, como alcance. `extra` se mezcla encima para lo que el perfil no trae (un `cap`, un
 * `to_domains`), y nunca al revés: un perfil no puede quitar un límite que alguien puso.
 */
export function perfil(nombre, extra = {}) {
  if (!Object.hasOwn(PERFILES, String(nombre))) {
    throw Object.assign(new Error(`unknown profile ${JSON.stringify(String(nombre))}; this house has: ${Object.keys(PERFILES).join(', ')}`), { status: 400 });
  }
  const base = PERFILES[String(nombre)];
  return { ...base, ...extra, ...(base.ops ? { ops: [...base.ops] } : {}) };
}

/**
 * Valida un alcance. Vocabulario CERRADO: una clave que esta casa no aplica hace que la
 * delegación se rechace nombrándola, porque un alcance guardado y no aplicado es autoridad de
 * más disfrazada de restricción.
 *
 * Devuelve `{ error }` o `{ scope }` con `ops` y `projects` normalizados (sin repetidos, en
 * minúsculas): dos listas que dicen lo mismo con otro orden son el mismo permiso.
 */
export function validarAlcance(scope) {
  if (scope == null) return { scope: null };
  if (typeof scope !== 'object' || Array.isArray(scope)) return { error: 'scope must be an object' };
  const ajenas = Object.keys(scope).filter((k) => !ALCANCE_CLAVES.includes(k));
  if (ajenas.length) return { error: `scope carries ${ajenas.map((k) => JSON.stringify(k)).join(', ')}, which this house does not apply; it accepts: ${ALCANCE_CLAVES.join(', ')}` };
  const out = { ...scope };

  if (scope.ops != null) {
    if (!Array.isArray(scope.ops) || scope.ops.length > OPS_MAX) return { error: `scope.ops must be a list of at most ${OPS_MAX} operations` };
    const malas = scope.ops.filter((o) => typeof o !== 'string' || !OPS.includes(o.toLowerCase()));
    if (malas.length) return { error: `scope.ops names ${malas.map((o) => JSON.stringify(String(o))).join(', ')}, which does not exist; the operations are: ${OPS.join(', ')}` };
    out.ops = [...new Set(scope.ops.map((o) => o.toLowerCase()))];
  }

  if (scope.projects != null) {
    if (!Array.isArray(scope.projects) || scope.projects.length > PROJECTS_MAX) return { error: `scope.projects must be a list of at most ${PROJECTS_MAX} project names` };
    const malos = scope.projects.filter((p) => typeof p !== 'string' || !p.trim() || p.length > PROYECTO_MAX);
    if (malos.length) return { error: `scope.projects must carry project names of 1 to ${PROYECTO_MAX} characters` };
    out.projects = [...new Set(scope.projects.map((p) => p.trim().toLowerCase()))];
  }

  return { scope: out };
}

/**
 * ¿El alcance del hijo cabe dentro del del padre? Devuelve la razón o null.
 *
 * ESTO NO REESCRIBE NADA, y es el arreglo de un defecto medido el 1-dic-2026. La casa venía
 * COMPLETANDO el alcance del hijo con el del padre («lo que el hijo no declara lo hereda») y
 * guardando el resultado. Pero la delegación la FIRMA el padre, y `resolver.js` verifica esa firma
 * al resolver la tarjeta: reescribir el alcance deja una firma que ya no cubre lo que dice. Medido
 * contra una casa local: un nieto registrado así daba `delegation not signed by <padre>` y NO
 * PODÍA MANDAR UN SOBRE. La prueba que lo cubría leía la tarjeta del almacén de la casa, nunca por
 * la cadena, así que estaba verde con el defecto vivo.
 *
 * Entonces: lo que no se declara NO se hereda; se EXIGE. Es la forma que ya tenía `messages_only`
 * —con ese mismo comentario al lado— y ahora vale para todos los campos. Un error ruidoso al
 * delegar es mucho mejor que una dirección que nace muda.
 */
export function limiteDeHerencia(padre, hijo) {
  if (!padre) return null;
  const h = hijo || {};

  if (padre.cap != null && (h.cap == null || h.cap > padre.cap)) {
    return h.cap == null
      ? `your own cap is ${padre.cap}, so the subagent has to declare a cap of at most ${padre.cap}: what you do not declare is not inherited, it is refused`
      : `a subagent cannot have a higher cap than its parent (${padre.cap})`;
  }
  for (const campo of ['types', 'to_domains', 'ops', 'projects']) {
    const p = padre[campo];
    if (!Array.isArray(p)) continue;
    const c = h[campo];
    if (!Array.isArray(c)) return `your own ${campo} is [${p.join(', ')}], so the subagent has to declare its own ${campo} within that list: what you do not declare is not inherited, it is refused`;
    const fuera = c.filter((x) => !p.includes(x));
    if (fuera.length) return `a subagent cannot widen ${campo} beyond its parent: ${fuera.map((x) => JSON.stringify(x)).join(', ')} ${fuera.length === 1 ? 'is' : 'are'} not in [${p.join(', ')}]`;
  }
  if (padre.messages_only && h.messages_only !== true) return 'a subagent of a messages-only address must itself be messages-only';
  return null;
}

/**
 * ¿Puede ejercer este verbo? Devuelve la razón o null.
 *
 * `ops` ausente no limita (ver la decisión 1 de la cabecera). `op === null` es un paso que no pide
 * permiso (una señal).
 */
export function limiteDeOp(scope, op) {
  if (!scope || !Array.isArray(scope.ops)) return null;
  if (op == null) return null;
  if (scope.ops.includes(op)) return null;
  return scope.ops.length
    ? `this address can only do ${scope.ops.join(', ')}, and this needs ${op}`
    : `this address has no operations granted, and this needs ${op}`;
}

/**
 * ¿Puede trabajar en este proyecto? Devuelve la razón o null.
 *
 * `projects` se aplica SÓLO a encargos, y es deliberado: en un encargo el proyecto es un campo de
 * primera clase, mientras en un mensaje es una etiqueta OPCIONAL que elige quien escribe. Usarla
 * como compuerta en los mensajes bloquearía todo mensaje sin etiqueta, que es un falso positivo
 * que retiene trabajo bueno — y acá vale precisión sobre cobertura.
 *
 * Cuando SÍ se aplica, falla CERRADO: un encargo sin proyecto no pasa una restricción por
 * proyecto. Dejarlo pasar convertiría «sólo en nyx5» en «en nyx5, o en cualquier encargo al que
 * nadie le puso proyecto».
 */
export function limiteDeProyecto(scope, project) {
  if (!scope || !Array.isArray(scope.projects)) return null;
  const p = project == null ? null : String(project).trim().toLowerCase();
  if (!p) return `this address only works on ${scope.projects.join(', ')}, and this encargo has no project`;
  if (scope.projects.includes(p)) return null;
  return `this address only works on ${scope.projects.join(', ')}, and this encargo is in ${p}`;
}

/**
 * El verbo del Libro, para la puerta del correo: un sobre a `libro@` ejerce `libro:gastar`.
 * Se calcula acá para que la lista de direcciones de sistema no se repita en la estafeta.
 */
export function pideGasto(env) {
  try {
    return (env?.to || []).some((t) => parseAddress(t).local === 'libro') || !!env?.stamp;
  } catch { return false; }
}
