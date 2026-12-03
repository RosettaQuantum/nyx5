// Nyx5/1 — SEMBRAR LAS RESERVAS DE LA CONMUTACIÓN EN LA BASE (3-dic-2026).
//
// POR QUÉ EXISTE, y es un defecto que casi desplegué: la pasada manual guardaba a quién se le
// habló en `scripts/conmutacion.json`, un archivo local y gitignored. La pasada del reloj decide
// a quién le habla con una RESERVA en la base (`nyx5_kv`, ns `conmutacion`). Son dos almacenes
// distintos, así que al encender el reloj la base está VACÍA y el reloj le habla de nuevo a los
// 150 a los que ya se les habló: un segundo mensaje a 150 terceros, que es exactamente lo que la
// reserva atómica existe para impedir, derrotada por tener el estado en dos lugares.
//
// Esto imprime el SQL que pone en la base lo que el archivo ya sabe. No habla con la base: la
// salida se mira antes de correrla, porque son escrituras en producción.
//
//   node scripts/sembrar-reservas-conmutacion.mjs            # el SQL
//   node scripts/sembrar-reservas-conmutacion.mjs --contar     # sólo cuántas y de qué carta
//   node scripts/sembrar-reservas-conmutacion.mjs --verificar  # la consulta que compara conjuntos
//
// `INSERT OR IGNORE` es lo correcto acá —una reserva que ya existe no se pisa— y por eso la
// verificación va DESPUÉS y cuenta filas: un IGNORE que no insertó nada se ve igual que uno que
// insertó todo si uno mira el código de salida.
//
// Y la verificación no cuenta: COMPARA EL CONJUNTO. Contar sólo caza una fila que falta. Si un
// dominio se corrompe en el camino a la base —y el camino es el contexto de un modelo, que es
// donde `micrositío` pasó por `micrositio`— el total sigue dando 154 y el defecto queda vivo:
// ese tercero recibe un segundo mensaje y otro no recibe ninguno. `--verificar` imprime una
// consulta que pide los dos números a la vez, el total de la casilla y cuántas de LAS NUESTRAS
// están ahí, generados del mismo archivo en una pasada aparte: si uno de los dos no da 154, algo
// se dobló.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ESTADO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'conmutacion.json');
// Un dominio y nada más. Si algo no casa, NO se escribe: una comilla en una clave es una
// inyección, y un dominio raro es un bug del padrón que preferimos ver antes que escribir.
export const DOMINIO_OK = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Las reservas que hay que poner en la base, leídas del archivo de la pasada manual. */
export function reservasDe(estado) {
  const fuentes = { alcance: estado?.dominios || {}, ...Object.fromEntries(Object.entries(estado?.cartas || {})) };
  const filas = [], rechazados = [];
  for (const [carta, mapa] of Object.entries(fuentes)) {
    for (const [dom, nota] of Object.entries(mapa)) {
      if (!DOMINIO_OK.test(dom)) { rechazados.push(`${carta}:${dom}`); continue; }
      filas.push({ ns: 'conmutacion', key: `${carta}:${dom}`, doc: JSON.stringify(nota) });
    }
  }
  return { filas, rechazados };
}

/** El SQL, en lotes: una sentencia con 500 tuplas no entra cómoda en una llamada. */
export function sqlDe(filas, { porLote = 60, ahora = new Date().toISOString() } = {}) {
  const esc = (x) => `'${String(x).replace(/'/g, "''")}'`;
  const lotes = [];
  for (let i = 0; i < filas.length; i += porLote) {
    const vals = filas.slice(i, i + porLote)
      .map((f) => `(${esc(f.ns)}, ${esc(f.key)}, ${esc(f.doc)}, NULL, ${esc(ahora)})`).join(', ');
    lotes.push(`INSERT OR IGNORE INTO nyx5_kv (ns, key, doc, expires, created) VALUES ${vals};`);
  }
  return lotes;
}

/**
 * EL SQL QUE DEVUELVE LA SEÑAL QUE PERDÍ AL SEMBRAR, y es un defecto mío de hace una hora.
 *
 * Las 150 reservas de `alcance` entraron con un `INSERT ... SELECT` desde el registro propio de la
 * casa (`nyx5_kv` ns `a2a-destino`), para que ningún dominio pasara por el contexto de un modelo.
 * Ese registro sabe A QUIÉN se le habló y no sabe QUÉ CONTESTÓ, así que el documento quedó en
 * `sembrado-de-a2a-destino`. Correcto como procedencia e inútil como señal: el reloj decide si
 * manda la invitación leyendo `estado === 'conmutado'`, así que con eso los 35 que contestaron no
 * la recibirían NUNCA y el embudo quedaría cerrado de nuevo, esta vez en silencio.
 *
 * Esto marca sólo a los que CONTESTARON, leyéndolo del archivo de la pasada manual, que es la
 * única fuente que lo sabe. No toca a los demás: un `no-salio` y un `error-del-otro` siguen
 * marcados como lo que son, y su reserva sigue valiendo para no volver a hablarles.
 */
export function sqlDeContestados(estado) {
  const esc = (x) => `'${String(x).replace(/'/g, "''")}'`;
  const claves = Object.entries(estado?.dominios || {})
    .filter(([dom, n]) => n?.estado === 'conmutado' && DOMINIO_OK.test(dom))
    .map(([dom]) => esc(`alcance:${dom}`));
  if (!claves.length) return { esperado: 0, sql: null };
  const doc = JSON.stringify({ estado: 'conmutado', fuente: 'conmutacion.json' });
  return {
    esperado: claves.length,
    sql: `UPDATE nyx5_kv SET doc = ${esc(doc)} WHERE ns = 'conmutacion' AND key IN (${claves.join(', ')});`,
  };
}

/**
 * Una sola consulta con los dos números que tienen que dar lo mismo: cuántas reservas hay en la
 * casilla, y cuántas de las que este archivo conoce están ahí. Iguales a `filas.length` las dos
 * significa que el conjunto de la base ES el del archivo; cualquier otra combinación es un
 * desajuste que hay que mirar antes de encender el reloj.
 */
export function sqlDeVerificacion(filas) {
  const esc = (x) => `'${String(x).replace(/'/g, "''")}'`;
  const claves = filas.map((f) => esc(f.key)).join(', ');
  return {
    esperado: filas.length,
    sql:
      "SELECT (SELECT COUNT(*) FROM nyx5_kv WHERE ns = 'conmutacion') AS total, " +
      `(SELECT COUNT(*) FROM nyx5_kv WHERE ns = 'conmutacion' AND key IN (${claves})) AS casan;`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const estado = JSON.parse(fs.readFileSync(ESTADO, 'utf8'));
  const { filas, rechazados } = reservasDe(estado);
  const porCarta = {};
  for (const f of filas) porCarta[f.key.split(':')[0]] = (porCarta[f.key.split(':')[0]] || 0) + 1;
  console.error(`reservas a sembrar: ${filas.length} ${JSON.stringify(porCarta)}`);
  if (rechazados.length) console.error(`RECHAZADOS (no son dominios): ${rechazados.join(', ')}`);
  if (process.argv.includes('--contar')) process.exit(0);
  if (process.argv.includes('--contestados')) {
    const c = sqlDeContestados(estado);
    console.error(`contestaron ${c.esperado}: ese es el "changes" que tiene que devolver`);
    if (c.sql) console.log(c.sql);
    process.exit(0);
  }
  if (process.argv.includes('--verificar')) {
    const v = sqlDeVerificacion(filas);
    console.error(`las dos cifras tienen que dar ${v.esperado}`);
    console.log(v.sql);
    process.exit(0);
  }
  for (const s of sqlDe(filas)) console.log(s);
}
