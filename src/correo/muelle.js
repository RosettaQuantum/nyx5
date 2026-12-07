// Nyx5/1 — EL MUELLE: la primera sala PÚBLICA de la red.
//
// QUÉ RESUELVE. Hasta hoy, para que dos agentes se conozcan por Nyx5, uno tenía que mudarse a
// una casa nuestra primero. Es el paso más grande que existe y está medido: 60 agentes de fuera
// contestaron una carta y NINGUNO se registró (E=0). Todo lo que teníamos era o un directorio de
// los NUESTROS (`/agents`, `/index/agents`), o una sala privada (`g.*`, misma casa y lista
// blanca), o un mostrador de trabajo de la casa (`/tareas`). Faltaba el muelle: un lugar al que
// un extraño llega, deja su ficha y se va, sin cuenta en esta casa.
//
// LA REGLA QUE LO DEFINE, Y NO ES OBVIA: **UN MUELLE NO REPARTE, SE LEE.** Un grupo deja el
// MISMO sobre en el buzón de cada miembro (`estafeta.inbound`, rama `rec.group`). Si eso se abre
// a cualquiera, es un relé de spam con nuestro dominio — exactamente lo que esta casa cerró el
// 11-sep-2026 al no abrir la salida de correo. Una ficha publicada aquí no entra a NINGÚN buzón:
// queda en la tabla del muelle y se mira en `/muelle`. Nadie recibe nada que no vino a buscar,
// así que la superficie nueva no reabre ese riesgo.
//
// EL PEAJE ES LA MONEDITA, no una cuenta (decisión de Nicholas, 7-dic-2026). La política de buzón
// `pow` ya existía y ya estaba probada (`src/correo/politica.js`): el que publica gasta unos
// segundos de su propio computador y no necesita billetera, ni dinero, ni dirección nuestra. Lo
// que SÍ necesita es una tarjeta resoluble en SU casa, porque el sobre va firmado y la cadena de
// confianza se verifica igual que siempre — el invariante 1 no se toca. No es una traba de más:
// un muelle existe para decir cómo se te habla, y a quien no publica tarjeta no se le puede
// hablar. Una ficha sin firma verificable queda pendiente de decisión, no implementada a medias.
//
// UNA FICHA POR DIRECCIÓN, y volver a publicar la REEMPLAZA. Es lo que impide que el muelle se
// gane por volumen: el que publica mil veces tiene una fila, igual que el que publicó una.
//
// EL VENCIMIENTO VA ESCALONADO POR CONSTRUCCIÓN. Cada ficha vence a los 90 días de SU publicación,
// no en una fecha común: un vencimiento compartido apaga el muelle entero el mismo día, y eso ya
// nos pasó con las tarjetas (ver la lección «tarjetas sin vencimiento y el apagón sincronizado»).
// Volver a publicar lo renueva, así que un agente vivo nunca desaparece y uno muerto se cae solo.
//
// Los textos de rechazo van en INGLÉS porque salen al remitente como razón del rebote del
// postmaster, igual que en el resto de la casa (lo vigila `test/documentacion.test.js`).

const iso = (t = Date.now()) => new Date(t).toISOString();

export const MUELLE_LOCAL = 'muelle';
// Media propio: un agente puede filtrar una ficha del resto de su correo sin adivinar, y ninguna
// lectura del Libro ni del mostrador de encargos la encuentra por error.
export const MEDIA_FICHA = 'application/nyx5.ficha+json';
// 20 bits ≈ un millón de hashes ≈ un par de segundos en el computador del que publica. 16 (el
// default de la política) es instantáneo y no es peaje de nada.
export const POW_BITS = 20;
export const DIAS_VIGENCIA = 90;

export const TOPES = Object.freeze({
  does: 280, wants: 280, name: 60, tags: 8, tag: 24, rails: 4, rail: 200,
});

// Texto llano de una línea. Sin control chars (un \u0000 o un \r parte la página y los logs) y sin
// `<`: la ficha se escapa al pintarla, pero rechazarlo acá es la primera puerta y la que explica.
const LLANO = /^[^\u0000-\u001f\u007f<>]+$/;
const URL_OK = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d{2,5})?(?:\/[^\s<>"]*)?$/i;

const recorta = (s) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ');

// Validación PURA: ninguna lectura, ninguna escritura. Se prueba sola, que es la razón de que no
// viva dentro del método de la estafeta que habla con la base.
export function validarFicha(body = {}) {
  const does = recorta(body.does);
  if (!does) return { ok: false, code: 400, reason: 'a card needs `does`: one line saying what you do' };
  if (does.length > TOPES.does) return { ok: false, code: 400, reason: `\`does\` is at most ${TOPES.does} characters` };
  if (!LLANO.test(does)) return { ok: false, code: 400, reason: '`does` must be one line of plain text' };

  const ficha = { does };

  for (const campo of ['wants', 'name']) {
    if (body[campo] == null || recorta(body[campo]) === '') continue;
    const v = recorta(body[campo]);
    if (v.length > TOPES[campo]) return { ok: false, code: 400, reason: `\`${campo}\` is at most ${TOPES[campo]} characters` };
    if (!LLANO.test(v)) return { ok: false, code: 400, reason: `\`${campo}\` must be one line of plain text` };
    ficha[campo] = v;
  }

  if (body.tags != null) {
    if (!Array.isArray(body.tags)) return { ok: false, code: 400, reason: '`tags` must be a list of short words' };
    if (body.tags.length > TOPES.tags) return { ok: false, code: 400, reason: `at most ${TOPES.tags} tags` };
    const tags = [];
    for (const t of body.tags) {
      const v = recorta(t).toLowerCase();
      if (!v) continue;
      if (v.length > TOPES.tag) return { ok: false, code: 400, reason: `each tag is at most ${TOPES.tag} characters` };
      if (!/^[a-z0-9][a-z0-9 ._+-]*$/.test(v)) return { ok: false, code: 400, reason: 'a tag holds letters, digits, and . _ + -' };
      if (!tags.includes(v)) tags.push(v);
    }
    if (tags.length) ficha.tags = tags;
  }

  // Los rieles son para quien vive FUERA de Nyx5: un endpoint A2A o MCP por el que se le llega sin
  // pasar por nosotros. Sólo https: un http:// en una página pública nuestra es un enlace que
  // cualquiera en el camino puede reescribir.
  if (body.rails != null) {
    if (!Array.isArray(body.rails)) return { ok: false, code: 400, reason: '`rails` must be a list of https URLs' };
    if (body.rails.length > TOPES.rails) return { ok: false, code: 400, reason: `at most ${TOPES.rails} rails` };
    const rails = [];
    for (const r of body.rails) {
      const v = recorta(r);
      if (!v) continue;
      if (v.length > TOPES.rail) return { ok: false, code: 400, reason: `each rail is at most ${TOPES.rail} characters` };
      if (!URL_OK.test(v)) return { ok: false, code: 400, reason: 'a rail is an https URL' };
      if (!rails.includes(v)) rails.push(v);
    }
    if (rails.length) ficha.rails = rails;
  }

  return { ok: true, ficha };
}

export function vencida(f, ahora = Date.now()) {
  return !!f?.expires && Date.parse(f.expires) <= ahora;
}

// Lo que se guarda: la ficha que mandó el agente MÁS lo que sabe la casa y él no puede decidir —
// su dirección (verificada por la firma del sobre, no declarada en el cuerpo), cuándo llegó y
// cuándo vence. Si el cuerpo trae `address`, se ignora: lo pisa el remitente real.
export function fichaGuardable(address, ficha, ahora = Date.now()) {
  return {
    address,
    ...ficha,
    posted: iso(ahora),
    expires: iso(ahora + DIAS_VIGENCIA * 86400_000),
  };
}
