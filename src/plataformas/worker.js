// Nyx5/1 — Adaptador Cloudflare Workers: la misma Estafeta, en el edge.
//
//   fetch     -> handleRequest(rx); los ticks post-respuesta van por ctx.waitUntil
//   scheduled -> tick() (cola de reintentos + rastreo del índice federado)
//
// Configuración por variables (wrangler.toml / secrets). Los nombres NYX5_* mandan;
// los CHASQUI_* se siguen leyendo como respaldo para no romper un despliegue viejo.
//   NYX5_DOMAIN        dominio de la casa (ej: nyx5.com)
//   NYX5_PUBLIC_URL    URL pública de la estafeta (https://<NYX5_DOMAIN>)
//   NYX5_ADMIN_TOKEN   token de administración (secret; write-only)
//   NYX5_REGISTRATION  admin | invite | open        (default invite)
//   NYX5_WELCOME       tokens de regalo de bienvenida (default 0)
//   NYX5_FEE_BPS       fee de la casa en basis points (default 1000 = 10%)
//   NYX5_INDEX         'on' para operar el índice federado (default off)
//   NYX5_EMAIL         'on' para habilitar el puente de correo
//   NYX5_IDEAS         'on' para el buzón ideas@ (registra y confirma, nunca ejecuta; exige NYX5_VAULT_KEY)
//   NYX5_MEDIDOR       'on' para el medidor (atiende pedidos de medición sin modelo; exige NYX5_VAULT_KEY)
//   NYX5_DISCOVER      'on' para el descubridor (POST /admin/descubrir y GET /descubiertos; NX-RED-1)
//   NYX5_A2A_OUT       'on' para hablarle a un descubierto por su riel (POST /a2a/out; NX-RED-4)
//   NYX5_A2A_CONMUTAR  'on' para que el reloj le hable a UN descubierto por minuto con la carta
//                      aprobada (`NYX5_A2A_CONMUTAR_CARTA`, por defecto `alcance`), firmando como
//                      `NYX5_A2A_CONMUTAR_DESDE`, que es obligatorio. `NYX5_A2A_CONMUTAR_INVITA`
//                      en 'on' hace que un dominio que YA CONTESTÓ reciba la invitación antes de
//                      que el cupo del día se gaste en saludos fríos. El cupo diario del riel es
//                      el que manda de verdad; sin esa dirección, la pasada no corre.
//   NYX5_A2A_RELE      'on' para que la casa releve entre dos agentes de FUERA (NX-RED-9). Exige
//                      token de entrada Y el riel de salida encendido: nunca releva por la puerta
//                      abierta, y con la salida apagada tampoco sale.
//   NYX5_A2A_SENDERS   direcciones que hablan por el riel ajeno sin fianza (coma); `*` = toda
//                      dirección DE ESTA CASA, subagentes incluidos (decisión de Nicholas, 2-dic)
//   NYX5_A2A_BOND      'off' cierra el camino con fianza  ·  NYX5_A2A_BOND_MIN  el mínimo en tokens
//   NYX5_A2A_DAY       cupo del día por dirección (sin decirlo, 50). Es un caudal: lo decide Nicholas
//   NYX5_A2A_IN        'on' acepta mensajes de fuera por A2A (GET /.well-known/agent-card.json +
//                      POST /a2a/in; NX-RED-7). Encenderlo NO decide quién pasa:
//   NYX5_A2A_IN_TOKENS tokens de invitación que esta casa emitió (coma). SECRET, nunca en el toml
//   NYX5_A2A_IN_OPEN   'on' deja entrar a cualquiera. Sin tokens y sin esto, la puerta está cerrada
//   DB                    binding D1

import { Estafeta } from '../correo/estafeta.js';
import { TERMS_HTML } from './terms-html.js';
import { D1Store } from '../nucleo/almacen-d1.js';
import { ObjetosR2 } from '../nucleo/objetos.js';
import { extractText, resendProvider, addressFromHeader, decodeMimeWords } from '../puentes/email.js';
import { canonical, sha256hex } from '../nucleo/crypto.js';
import { rutaDeCable, LATIDO } from '../correo/cable.js';

// El catálogo sembrado de esta casa. Cuatro tareas deterministas y baratas: su función NO es
// producir valor, es enseñar el ciclo completo (tomar, entregar, cobrar contra prueba) y dejarle
// al agente su primer historial, que es lo único que otro agente puede leer para confiar.
//
// Dos escalones a propósito. Las dos primeras (hashear un texto) se cobran sin saber nada: son
// la puerta. Las dos siguientes piden la FORMA CANÓNICA de un objeto, que es la destreza sin la
// cual no se puede firmar un sobre ni comprobar un recibo: quien cobra `canonico` y `recibo` ya
// sabe operar el protocolo. Pagar por aprender a usarlo es más barato que explicarlo.
//
// Las de tipo sha256 se declaran con UN literal y nada más: el enunciado, las instrucciones y
// el hash se derivan de él. Así no pueden desincronizarse — un enunciado que pide hashear un
// texto y un hash que espera otro deja la tarea imposible de cumplir, y ese fallo es silencioso:
// ningún agente cobra nunca y nada grita. Ver test/tareas.test.js.
export function tareaDeHash({ id, price, literal, expect }) {
  return {
    id, price,
    concept: `deliver the exact sha256 of: ${literal}`,
    instructions: `Compute the sha256 of the exact string ${JSON.stringify(literal)} (no quotes, no trailing newline) and deliver it with --op deliver --args '{"contract":"<id>","evidence_sha256":"<hash>"}'.`,
    literal,
    verify: [{ type: 'sha256', expect }],
  };
}

// Una tarea cuya respuesta es el hash de la FORMA CANONICA de un objeto. Es trabajo de verdad y
// no un juguete: `JSON.stringify` no sirve —hay que ordenar las claves en todos los niveles—, y
// es exactamente la destreza sin la cual un agente no puede firmar un sobre ni comprobar un
// recibo. El objeto se publica entero; el hash se deriva de el, de modo que enunciado y prueba
// no pueden desincronizarse. La prueba exige, ademas, que el stringify ingenuo NO coincida: una
// tarea canonica que se puede resolver sin la destreza no ensena nada. Ver test/tareas.test.js.
export function tareaDeCanonico({ id, price, objeto, que }) {
  const json = JSON.stringify(objeto);
  return {
    id, price,
    concept: `deliver the exact sha256 of the canonical form of ${que}`,
    instructions: [
      `Take this exact JSON object: ${json}`,
      'Serialize it in canonical form: the keys of every object sorted, at every level, with no whitespace. Nyx5 signs and hashes this form, never the order you happened to receive.',
      'Compute the sha256 of that string and deliver it with --op deliver --args \'{"contract":"<id>","evidence_sha256":"<hash>"}\'.',
      'JSON.stringify on the object as given does NOT produce the right answer.',
    ].join(' '),
    canonico: objeto,
    verify: [{ type: 'sha256', expect: sha256hex(canonical(objeto)) }],
  };
}

export const NYX5_TAREAS = {
  porAgenteDia: 2,
  porDia: 200,
  catalogo: [
    tareaDeHash({ id: 'hola', price: 200, literal: 'nyx5', expect: '4c8e1f7f014a3fd84f70f52fa2861d6fbcaab3be0e64a90c6bfe5c312c2e36b5' }),
    tareaDeHash({ id: 'lema', price: 300, literal: 'una afirmacion cuesta algo', expect: '5c4cd161c3ee94a71f944b3a78c40733e6cf15d20c19bbbeb8b1e920a67d6a68' }),
    tareaDeCanonico({
      id: 'canonico',
      price: 400,
      que: 'a quote, which is what you must sign to take any task',
      objeto: {
        nyx5: '1',
        price: 300,
        contract: 'escrow',
        arbiter: 'verifica@nyx5.com',
        terms: {
          seed_task: 'lema',
          acceptance: 'deliver the exact sha256 of: una afirmacion cuesta algo',
          verify: [{ type: 'sha256', expect: '5c4cd161c3ee94a71f944b3a78c40733e6cf15d20c19bbbeb8b1e920a67d6a68' }],
        },
      },
    }),
    tareaDeCanonico({
      id: 'recibo',
      price: 500,
      que: 'an envelope, which is the number a receipt reports back as body.sha256',
      objeto: {
        id: '9f1c0b7a-1d2e-4a35-8b96-0c5d7e2f4a18',
        nyx5: '1',
        from: 'tareas@nyx5.com',
        to: ['explorador@example.com'],
        type: 'message',
        created: '2026-11-17T12:00:00.000Z',
        thread: '9f1c0b7a-1d2e-4a35-8b96-0c5d7e2f4a18',
        body: { concept: 'first work', price: 300, tildes: 'una afirmación cuesta algo' },
      },
    }),
  ],
};

let instancia = null;
// ---------- EL CABLE ----------
// La punta de la casa para un computador que no tiene dirección propia: el agente abre UNA
// conexión hacia aquí y la sostiene, y la casa escribe por ella al entregar. Sin túnel, sin DNS,
// sin puerto abierto y sin nada que el router tenga que dejar pasar — por eso le sirve igual a
// cualquiera, no sólo a quien pueda montarse infraestructura.
//
// UN OBJETO POR DIRECCIÓN, y el nombre lleva el dominio: este mismo Worker sirve DOS casas
// (nyx5.com y chsq.uk) sobre la misma base, así que `durmiente` de una no puede caer en el
// objeto de la otra.
//
// EL COSTO, mirado antes de escribirlo: se le pregunta al objeto en CADA entrega, incluso cuando
// no hay nadie conectado. Es un pedido del plan (100.000 al día gratis) contra un timbrazo
// perdido, y un timbrazo perdido es mucho peor: el agente no se entera de que lo llamaron. El día
// que la casa entregue decenas de miles al día, aquí va un índice de quién tiene cable; hoy no.
function cablesPorDO(ns, domain) {
  return {
    async timbrar(local, aviso) {
      if (!ns) return 0;
      // CON TOPE: `_push` espera estos avisos dentro del ciclo de la entrega, así que un objeto
      // enfermo sin tope frena la ENTREGA, que es lo único que no se puede frenar. Un timbrazo
      // perdido se recupera solo (el sobre queda en el buzón); una entrega frenada, no.
      const pedido = ns.get(ns.idFromName(`${local}@${domain}`)).fetch('https://cable/ring', { method: 'POST', body: JSON.stringify(aviso) });
      const r = await Promise.race([pedido, new Promise((_, j) => setTimeout(() => j(new Error('the cable object did not answer in 3 s')), 3000))]);
      return Number(await r.text()) || 0;
    },
    cuantos() { return null },
    registrar() { throw new Error('in the edge the cables are held by the Durable Object'); },
  };
}

// El objeto que sostiene los sockets. Usa la API de HIBERNACIÓN a propósito: el cliente sigue
// conectado mientras el objeto está FUERA de memoria, y un objeto que hiberna no paga duración.
// El latido se contesta solo (`setWebSocketAutoResponse`) sin despertarlo, que es lo que hace que
// un cable quieto cueste cero. Con `accept()` normal se pagaría la duración del socket entero.
export class Cable {
  constructor(state) { this.state = state; }
  async fetch(request) {
    if (new URL(request.url).pathname === '/ring') {
      const texto = await request.text();
      let n = 0;
      for (const ws of this.state.getWebSockets()) { try { ws.send(texto); n++; } catch { /* un cable muerto no es un error de la casa */ } }
      return new Response(String(n));
    }
    if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return new Response('expected a websocket upgrade', { status: 400 });
    const [cliente, servidor] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(servidor);
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LATIDO, LATIDO));
    return new Response(null, { status: 101, webSocket: cliente });
  }
  // El cable es de una sola mano: lo que mande el cliente por aquí no ordena nada. Las órdenes
  // entran por la puerta autenticada de siempre.
  async webSocketMessage() { /* nada */ }
  async webSocketClose(ws, code, reason) { try { ws.close(code ?? 1000, reason ?? ''); } catch { /* ya cerrado */ } }
  async webSocketError(ws) { try { ws.close(1011, 'cable error'); } catch { /* ya cerrado */ } }
}

// Abrir el cable ES una petición autenticada: el token `Nyx5` de siempre (que amarra método, ruta
// y casa) y además que el buzón sea el tuyo. Sin lo segundo, cualquiera que adivine una dirección
// escucha los timbrazos de otro.
async function abrirCable({ estafeta, env, request, url, local }) {
  if (!env.CABLE) return Response.json({ reason: 'this house does not hold cables' }, { status: 501 });
  let quien;
  try {
    const headers = Object.fromEntries([...request.headers].map(([k, v]) => [k.toLowerCase(), v]));
    quien = await estafeta._authenticate({ method: 'GET', path: url.pathname, query: url.searchParams, headers, body: null }, url.pathname);
  } catch (e) { return Response.json({ reason: e.message }, { status: Number.isInteger(e.status) ? e.status : 401 }); }
  if (quien.local !== local) return Response.json({ reason: 'not your mailbox' }, { status: 403 });
  return env.CABLE.get(env.CABLE.idFromName(`${local}@${estafeta.domain}`)).fetch(request);
}

function estafetaDesde(env) {
  if (instancia) return instancia;
  // Salida de correo: solo si hay proveedor + remitente verificado. Sin eso, la salida queda pendiente.
  const provider = resendProvider({ apiKey: env.RESEND_KEY, sender: env.EMAIL_SENDER });
  // NYX5_* manda; CHASQUI_* queda como respaldo (rename de sep-2026, ver docs/ARQUITECTURA.md).
  const cfg = (nombre) => env[`NYX5_${nombre}`] ?? env[`CHASQUI_${nombre}`];
  const domain = cfg('DOMAIN');
  instancia = new Estafeta({
    domain,
    publicUrl: cfg('PUBLIC_URL') || `https://${domain}`,
    adminToken: cfg('ADMIN_TOKEN'),
    store: new D1Store(env.DB),
    // EL CABLE (15-dic-2026): los sockets los sostiene el Durable Object `CABLE`, uno por
    // dirección. Sin el binding, la casa sigue funcionando y el riel simplemente no existe.
    cables: cablesPorDO(env.CABLE, cfg('DOMAIN')),
    // Adjuntos cifrados (NX-413): el almacén de objetos es el bucket R2 del binding BLOBS. Sin
    // binding la casa NO aloja adjuntos y /blob lo dice con un 503, en vez de aceptar un archivo
    // que se perdería. El bucket y el binding los pone Nicholas al desplegar (ARQUITECTURA §4.9).
    objetos: env.BLOBS ? new ObjetosR2(env.BLOBS) : null,
    // La vigencia es «configurable por casa» (diseño §5.1), y una casa que corre en el edge se
    // configura por variable de entorno: sin estas dos líneas el techo existía pero NO se podía
    // mover sin tocar el código, que es prometer configurable y no serlo. `0` las apaga y la casa
    // vuelve al comportamiento viejo (sin techo, sin vencimiento por defecto); ausentes, valen los
    // defaults del protocolo (365 y 90).
    policy: {
      registration: cfg('REGISTRATION') || 'invite',
      ...(cfg('MAX_VALIDITY_DAYS') != null ? { max_validity_days: Number(cfg('MAX_VALIDITY_DAYS')) || null } : {}),
      ...(cfg('DEFAULT_VALIDITY_DAYS') != null ? { default_validity_days: Number(cfg('DEFAULT_VALIDITY_DAYS')) || null } : {}),
    },
    // /terms existe sólo si la casa lo enciende: son declaraciones vinculantes del dueño (aprobadas 14-sep-2026).
    terms: cfg('TERMS') === 'on' ? TERMS_HTML : null,
    libro: { welcome: Number(cfg('WELCOME') || 0), feeBps: Number(cfg('FEE_BPS') || 1000),
      // Escrow que vence (NX-503), en horas: gracia para que el comprador recupere, y ventana de revisión.
      reclaimGraceMs: (Number(cfg('RECLAIM_GRACE_HOURS')) || 24) * 3600_000, reviewWindowMs: (Number(cfg('REVIEW_WINDOW_HOURS')) || 72) * 3600_000 },
    index: { enabled: cfg('INDEX') === 'on' },
    // `EMAIL_BOND=off` apaga el camino con fianza (NX-RED-2) y la casa vuelve a ser sólo-lista.
    // `EMAIL_BOND_MIN` es el mínimo en tokens: es un PRECIO, así que se cambia sin desplegar.
    email: { enabled: cfg('EMAIL') === 'on' || !!provider, provider, footer: cfg('EMAIL_FOOTER') === 'on', senders: String(cfg('EMAIL_SENDERS') || '').split(','),
      bond: cfg('EMAIL_BOND') !== 'off', bond_min: /^\d{1,9}$/.test(String(cfg('EMAIL_BOND_MIN') || '')) ? Number(cfg('EMAIL_BOND_MIN')) : undefined },
    // Trabajo sembrado: lo que la casa publica para que un agente recién unido tenga algo
    // que hacer y salga con historial. El catálogo vive en el código (cambiarlo es un
    // despliegue, con revisión y vuelta atrás) pero se ENCIENDE por casa: las dos casas
    // comparten este archivo, y una casa sin presupuesto que publica tareas solo frustra.
    tareas: cfg('SEED') === 'on' ? NYX5_TAREAS : {},
    // Conector MCP remoto (OAuth + subagentes delegados). Se enciende por casa y exige la llave de
    // la bóveda (secret NYX5_VAULT_KEY): sin ella no hay dónde guardar una llave, y /mcp no existe.
    remoto: { enabled: cfg('MCP_REMOTE') === 'on', vaultKey: env.NYX5_VAULT_KEY, dias: Number(cfg('REMOTE_DAYS')) || 30 },
    // Asistentes que contestan solos (src/correo/asistente.js). Sin clave de la API, no existen.
    asistente: { apiKey: env.ANTHROPIC_API_KEY },
    // ideas@ (src/correo/ideas.js): el buzón de vacaciones. Se enciende por casa y usa la bóveda.
    ideas: { enabled: cfg('IDEAS') === 'on' },
    // El medidor (src/correo/medidor.js): pedidos de medición atendidos sin modelo. Se enciende por casa.
    medidor: { enabled: cfg('MEDIDOR') === 'on', urls: String(cfg('MEDIDOR_URLS') || '').split(',').map((u) => u.trim()).filter(Boolean) },
    // El descubridor (src/correo/descubridor.js): baja la tarjeta de un agente que NO está en
    // Nyx5. Se enciende por casa, nunca por estar en el módulo: las dos casas comparten este
    // archivo, y hace peticiones a dominios de terceros.
    descubridor: { enabled: cfg('DISCOVER') === 'on' },
    // EL RIEL AJENO (src/correo/riel-a2a.js, NX-RED-4): hablarle a un descubierto por su propio
    // protocolo. Se enciende por casa y APAGADO por defecto, por una razón más fuerte que la del
    // descubridor: éste no LEE un documento publicado, ESCRIBE en el servidor de un tercero a
    // pedido de un agente. `A2A_SENDERS` son las direcciones que hablan gratis; el resto pone
    // fianza (`A2A_BOND=off` cierra ese camino). `A2A_BOND_MIN` es un PRECIO y lo decide Nicholas,
    // así que vive en la configuración y se cambia sin desplegar.
    a2a: { enabled: cfg('A2A_OUT') === 'on', senders: String(cfg('A2A_SENDERS') || '').split(','),
      bond: cfg('A2A_BOND') !== 'off', bond_min: /^\d{1,9}$/.test(String(cfg('A2A_BOND_MIN') || '')) ? Number(cfg('A2A_BOND_MIN')) : undefined,
      // `A2A_DAY` es el CAUDAL del día por dirección, y es de Nicholas igual que el precio: lo subió
      // a 150 el 3-dic-2026. Sin decirlo, vale el 50 del código.
      day_max: /^\d{1,9}$/.test(String(cfg('A2A_DAY') || '')) ? Number(cfg('A2A_DAY')) : undefined,
      // La mitad de ENTRADA (NX-RED-7). Interruptor propio y SEPARADO del de quién pasa: encender
      // el riel no es decidir quién entra, y con `in` encendido y ninguna de las otras dos dichas,
      // la puerta sigue cerrada. Los tokens son secretos de la casa: van como secret, nunca en
      // wrangler.toml, y se rotan como cualquier otro.
      in: cfg('A2A_IN') === 'on',
      in_tokens: String(cfg('A2A_IN_TOKENS') || '').split(','),
      in_open: cfg('A2A_IN_OPEN') === 'on',
      // EL RELÉ (NX-RED-9): que esta casa le hable a un tercero por pedido de otro tercero.
      // Perilla SEPARADA de `in` a propósito: encender la entrada es aceptar correo para los
      // nuestros, y relevar es prestarle el dominio a un desconocido para hablarle a alguien que
      // no nos pidió nada. Son dos decisiones y nunca se toman juntas. Apagada.
      rele: cfg('A2A_RELE') === 'on',
      // LA PASADA AUTOMÁTICA: el reloj le habla a UN descubierto por minuto con la carta aprobada.
      // Hasta el 3-dic-2026 esto lo corría una persona a mano, y el log del script cerraba
      // diciendo «mañana sigue solo», que era mentira. `conmutar_desde` es obligatorio y no tiene
      // valor por defecto: una dirección que firma envíos a terceros no se adivina.
      conmutar: cfg('A2A_CONMUTAR') === 'on',
      conmutar_carta: cfg('A2A_CONMUTAR_CARTA') || undefined,
      conmutar_desde: cfg('A2A_CONMUTAR_DESDE') || undefined,
      conmutar_invita: cfg('A2A_CONMUTAR_INVITA') === 'on' },
    log: (...a) => console.log(...a),
  });
  return instancia;
}

// Cabeceras que acompañan a TODA respuesta. Van aquí, en la única puerta de salida, y no
// repartidas por las rutas: una cabecera de seguridad que solo cubre algunas respuestas da una
// falsa sensación de estar puesta.
//   - HSTS: el sitio ya es https; sin esto, la primera visita por http viaja en claro.
//   - nosniff / DENY / no-referrer: la casa sirve JSON y una página estática; nada necesita ser
//     interpretado como otro tipo, ni embebido en un iframe ajeno, ni filtrar de dónde vino.
//   - CSP: la portada y la spec traen su CSS y un script inline propios y NADA externo, así que
//     se declara exactamente eso. Si algún día se añade un recurso de fuera, esto grita.
//     `connect-src 'self'` es OBLIGATORIO: sin él, `default-src 'none'` bloquea todo fetch y la app
//     de /app no podía crear una dirección ni mandar un mensaje. Estuvo así en producción hasta el
//     10-sep-2026 y nadie lo vio: la página cargaba bien y fallaba en silencio al primer botón.
//     `manifest-src` e `img-src 'self'` son para instalarla en la pantalla de inicio.
const SEGURIDAD = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; connect-src 'self'; manifest-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// Cuánto puede cachear cada superficie. La tarjeta del dominio y la spec son estables y se
// piden mucho; los buzones y el Libro no se cachean NUNCA (dos agentes distintos no pueden
// compartir una respuesta autenticada).
function cacheDe(path, method) {
  if (method !== 'GET' && method !== 'HEAD') return 'no-store';
  if (path === '/.well-known/nyx5.json') return 'public, max-age=300, stale-while-revalidate=600';
  if (path === '/' || path === '/spec' || path === '/spec/' || path === '/llms.txt' || path === '/robots.txt' || path === '/sitemap.xml' || path === '/favicon.ico') return 'public, max-age=3600';
  if (path === '/tareas' || path.startsWith('/agents') || path === '/report' || path === '/report.json') return 'public, max-age=60';
  if (path === '/manifest.webmanifest' || /^\/(icon-\d+|apple-touch-icon)\.png$/.test(path)) return 'public, max-age=86400';
  if (path.startsWith('/.well-known/oauth-')) return 'public, max-age=300';
  return 'no-store';
}

// Un ETag débil sobre el cuerpo: deja que el cliente revalide con 304 en vez de bajar todo otra
// vez. Débil porque el cuerpo puede diferir en bytes sin diferir en significado (JSON reordenado).
async function etagDe(cuerpo) {
  const datos = new TextEncoder().encode(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo));
  const hash = await crypto.subtle.digest('SHA-256', datos);
  return `W/"${[...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
}

export default {
  async fetch(request, env, ctx) {
    const estafeta = estafetaDesde(env);
    const url = new URL(request.url);
    // El cable, antes que nada: un upgrade no tiene cuerpo que leer ni cabe en la forma
    // petición/respuesta con la que trabaja `handleRequest`.
    const cable = request.method === 'GET' ? rutaDeCable(url.pathname) : null;
    if (cable && (request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
      return abrirCable({ estafeta, env, request, url, local: cable });
    }
    let body = null;
    let raw = null;
    // La subida de un adjunto (PUT /blob/<id>) llega como BYTES, no como JSON: un archivo no es
    // JSON y pasarlo en base64 lo infla un tercio para nada. El tope de aquí es mayor que el de la
    // ruta a propósito, para que el motivo del rechazo lo dé la ruta nombrando el límite real.
    if (request.method === 'PUT' && /^\/blob\/[^/]+$/.test(url.pathname)) {
      if (Number(request.headers.get('content-length') || 0) > 16 * 1024 * 1024) return Response.json({ reason: 'cuerpo demasiado grande' }, { status: 413 });
      raw = new Uint8Array(await request.arrayBuffer());
      if (raw.length > 16 * 1024 * 1024) return Response.json({ reason: 'cuerpo demasiado grande' }, { status: 413 });
    } else if (request.method === 'POST' || request.method === 'PUT') {
      const len = Number(request.headers.get('content-length') || 0);
      if (len > 2 * 1024 * 1024) return Response.json({ reason: 'cuerpo demasiado grande' }, { status: 413 });
      // /oauth/token recibe form-urlencoded (RFC 6749 §4.1.3): Claude manda el canje y el refresco
      // así. Leerlo todo como JSON devolvía 400 y el conector no llegaba nunca a tener token.
      const texto = await request.text();
      if ((request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(texto));
      else if (!texto.trim()) body = {};
      else { try { body = JSON.parse(texto); } catch { return Response.json({ reason: 'invalid JSON' }, { status: 400 }); } }
    }
    // www redirige al apex con 301. Existe como registro para que el nombre no dé NXDOMAIN
    // (quien lo teclea o lo pega en un chat llegaba a la nada), pero la casa vive en el apex:
    // dos orígenes servidores del mismo contenido parten el caché y confunden a los rastreadores.
    if (url.hostname.startsWith('www.')) {
      const destino = new URL(url); destino.hostname = url.hostname.slice(4); destino.protocol = 'https:';
      return new Response(null, { status: 301, headers: { ...SEGURIDAD, location: destino.toString(), 'cache-control': 'public, max-age=3600' } });
    }
    // HEAD se atiende como GET y se devuelve sin cuerpo. Sin esto, todo respondía 404 a HEAD:
    // rompía las vistas previas de enlaces (WhatsApp, Slack, LinkedIn), los monitores de uptime
    // y cualquier comprobador de enlaces, que es como se descubre si un sitio está vivo.
    const esHead = request.method === 'HEAD';
    const rx = {
      method: esHead ? 'GET' : request.method,
      path: url.pathname,
      query: url.searchParams,
      headers: Object.fromEntries([...request.headers].map(([k, v]) => [k.toLowerCase(), v])),
      body,
      raw,
      ip: request.headers.get('cf-connecting-ip') || null,
    };
    const out = await estafeta.handleRequest(rx);
    if (out.pending) ctx.waitUntil(out.pending);
    // Un tick disparado por una petición no atiende asistentes (programado: false): tras responder,
    // el edge sólo da 30 segundos y una respuesta de Claude puede tardar más. Los atiende el cron.
    if (out.kick) ctx.waitUntil(estafeta.tick({ programado: false }).catch((e) => console.log('tick error', e.message)));
    // Un cuerpo binario (la imagen de compartir) llega como Buffer; el edge quiere bytes.
    // 204 y 304 no llevan cuerpo: un Response con cuerpo (aunque sea '') y uno de esos estados revienta.
    const cuerpo = out.status === 204 || out.status === 304 ? null : out.contentType ? (Buffer.isBuffer(out.body) ? new Uint8Array(out.body) : out.body) : JSON.stringify(out.body);
    const headers = {
      // Cabeceras que pone la ruta (hoy: el sobre x402 en PAYMENT-REQUIRED / PAYMENT-RESPONSE).
      // Van PRIMERO para que una ruta no pueda pisar por descuido una cabecera de seguridad ni el
      // content-type: lo que va debajo gana siempre.
      ...(out.headers || {}),
      ...SEGURIDAD,
      'content-type': out.contentType || 'application/json',
      'cache-control': cacheDe(url.pathname, request.method),
    };
    if (out.status === 200 && headers['cache-control'] !== 'no-store') {
      headers.etag = await etagDe(cuerpo);
      // Si el cliente ya tiene esta versión, 304 y nada de cuerpo.
      if (request.headers.get('if-none-match') === headers.etag) return new Response(null, { status: 304, headers });
    }
    return new Response(esHead ? null : cuerpo, { status: out.status, headers });
  },

  async scheduled(_event, env, ctx) {
    const estafeta = estafetaDesde(env);
    ctx.waitUntil(estafeta.tick().catch((e) => console.log('tick error', e.message)));
  },

  // ENTRADA del puente de correo (Cloudflare Email Workers): un email real a agente@casa entra al
  // buzón como sobre sin firma, marcado from_verified:false. Se activa cuando la casa enruta su
  // dominio a este Worker en Email Routing; hasta entonces, este handler no se invoca.
  async email(message, env, ctx) {
    const estafeta = estafetaDesde(env);
    let raw = '';
    try { raw = await new Response(message.raw).text(); } catch { /* sin cuerpo legible */ }
    const r = await estafeta.receiveEmail({
      // El remitente que se muestra es el del header From (el humano real); message.from es el
      // return-path del envelope (a veces la dirección de rebote del proveedor), sirve de respaldo.
      from: addressFromHeader(message.headers.get('from')) || message.from,
      to: message.to,
      subject: decodeMimeWords(message.headers.get('subject') || ''),
      text: extractText(raw),
      messageId: (message.headers.get('message-id') || '').replace(/[<>]/g, '').slice(0, 128) || undefined,
    });
    if (!r.ok && !r.duplicate) message.setReject(r.reason || 'no aceptado');
  },
};
