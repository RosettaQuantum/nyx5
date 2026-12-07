// Nyx5/1 — Estafeta: el servidor de un dominio (equivale al servidor de correo de gmail.com).
// Aloja los dos componentes del sistema: el Correo (sobres, buzones, cola) y el Libro (ledger y
// contratos). El Libro no tiene puerta propia: se opera escribiéndole a libro@<dominio>.
//
// Responsabilidades:
//   - publicar la tarjeta del dominio y certificar las tarjetas de sus agentes
//   - servicio de registro: alta por administrador, por invitación o abierta (con prueba de posesión
//     de la clave), nombres reservados, y un directorio público de los agentes de la casa
//   - recibir sobres de agentes propios (/outbound) y encolarlos: store-and-forward con reintentos
//   - recibir sobres de otras estafetas (/inbound), verificar la cadena de firmas y aplicar política
//   - guardar cada sobre en el buzón del destinatario hasta que el agente lo confirme (ack)
//   - avisar por webhook si el agente registró uno (push); si no, el agente hace poll
//   - entregar a libro@ los sobres de operación del Libro y repartir los recibos resultantes
//   - cobrar estampillas en buzones con política `stamp`
//   - opcionalmente, operar un índice federado de agentes (urn:nyx5:ext:indice)
//
// RUNTIME: esta clase no conoce node:http ni Workers. El transporte vive en src/plataformas/
// (node.js y worker.js) y habla con `handleRequest(rx)`: rx = { method, path, query, headers,
// body, ip } -> { status, body }. El almacenamiento es async (FileStore local, D1Store en el edge).

import { FileStore } from '../nucleo/almacen.js';
import { ObjetosDisco } from '../nucleo/objetos.js';
import { Resolver, parseAddress } from './resolver.js';
import { validateEnvelope, applyInboxPolicy, applyEmailPolicy, applyA2AInPolicy, RateLimiter, RateLimiterDurable, proyectoDe, resumenDe, nombreDeProyecto, validarPerfil, usdSinBilletera } from './politica.js';
import { generateKeys, generateSigningKeys, signObject, verifyObject, signBytes, verifyBytes, canonical, uuid, unb64u, sha256hex } from '../nucleo/crypto.js';
import { Libro, MEDIA, LibroError } from '../libro/libro.js';
import { veredicto, pruebasDe, pruebasDisponibles } from '../libro/verifica.js';
import { contratoPublico, ACP } from '../libro/contratos.js';
import { estadoDeCuenta, csvDe, nombreCsv } from '../libro/estado.js';
import { selloPublico } from '../libro/notaria.js';
import { Tareas } from '../libro/tareas.js';
// Un aviso de vencimiento es un documento con su propio media: quien lo recibe suele ser un
// agente, y distinguirlo por el tipo es más barato que leerle el texto.
export const MEDIA_VENCIMIENTO = 'application/nyx5.vencimiento+json';
import { MEDIA_ENCARGO, MEDIA_AVISO_ENCARGO, PASOS, aplicarPaso, crearEncargo, senalarEncargo, sinPlata, tablero, visiblePara, visibleParaAlguna } from '../libro/encargos.js';
import { validarAlcance, limiteDeHerencia, limiteDeOp, limiteDeProyecto, OP_DE_PASO, pideGasto } from './permisos.js';
import { vista } from '../libro/vista.js';
import { datosInforme, datosEmbudo, informeHtml } from '../libro/informe.js';
import { APP_HTML } from '../plataformas/app-html.js';
import { CONSOLA_HTML } from '../plataformas/consola-html.js';
import * as consola from './consola.js';
import { SPEC_HTML, LLMS_TXT } from '../plataformas/spec-html.js';
import { HOME_HTML } from '../plataformas/home-html.js';
import { tareasHtml } from '../plataformas/tareas-html.js';
import { OG_PNG_B64 } from '../plataformas/og-png.js';
import { inboundEnvelope, outboundPayload, isEmailAddress, FIANZA_CORREO } from '../puentes/email.js';
import { hablarA2A, sobreDeRespuesta, FIANZA_A2A, EXT_A2A, ENTRADA_A2A, tarjetaDeLaCasa, leerPedidoA2A, sobreDeEntrada, respuestaDeEntrada, errorDeEntrada, RUTA_ENTRADA, RUTA_TARJETA_CASA, EXT_A2A_IN } from './riel-a2a.js';
import { dominioDestino, RIEL_A2A } from './descubridor.js';
import { CARTAS, porQueNoSale } from './cartas.js';
import { MUELLE_LOCAL, MEDIA_FICHA, POW_BITS, DIAS_VIGENCIA as DIAS_MUELLE, validarFicha, fichaGuardable } from './muelle.js';
import { muelleHtml } from '../plataformas/muelle-html.js';
import * as x402 from '../puentes/x402.js';
import * as oauth from '../puentes/oauth.js';
import { atenderMcp } from '../puentes/mcp-remoto.js';
import { abrirBoveda } from '../nucleo/boveda.js';
import { ICONOS } from '../plataformas/iconos.js';
import { Agent } from './agente.js';
import { eventoDeCobro } from './cobro.js';
import { atenderAsistentes, gastoDe, PRECIOS, MEDIA_GATE } from './asistente.js';
import { atenderIdeas, paginaDeIdeas, puertaIdeas, LOCAL as IDEAS_LOCAL, VIA as IDEAS_VIA } from './ideas.js';
import { atenderMedidor, URLS_POR_DEFECTO as MEDIDOR_URLS, NS as MEDIDOR_NS, VIA as MEDIDOR_VIA, PERFIL as MEDIDOR_PERFIL } from './medidor.js';
import { subirAdjunto, bajarAdjunto, borrarAdjunto, limpiarAdjuntos, capacidadAdjuntos } from './adjuntos.js';
import { atenderEjecutores, despachar as despacharCi, despachable, validarConfig as validarCi, urlDe as urlCi, PROVEEDORES as CI_PROVEEDORES, INTENTOS as CI_INTENTOS, CUPO_DESPACHOS_DIA } from './ci.js';
import { validarFiltros, puntajeDe, precioMinimo, FILTROS } from './indice.js';
import { descubrirAgentes, CLASE as CLASE_DESCUBIERTA, ESPERA_DOMINIO_MS } from './descubridor.js';
import { descubrirMcp, RIEL_MCP } from './riel-mcp.js';

const now = () => Date.now();
const iso = (t = now()) => new Date(t).toISOString();
const RETRYABLE = new Set([408, 421, 425, 429, 500, 502, 503, 504]);
// CORS sólo donde lo necesita un cliente MCP que corre en un navegador (el MCP Inspector, por
// ejemplo): descubrimiento, registro, token y /mcp. El resto de la casa sigue siendo mismo-origen.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
  'access-control-max-age': '600',
};
const rutaCors = (p) => p.startsWith('/.well-known/oauth-') || p === '/oauth/register' || p === '/oauth/token' || p === '/mcp' || oauth.RUTA_INVITACION.test(p);
// La app se instala en la pantalla de inicio: en iPhone es lo que evita que Safari borre la llave
// del usuario a los siete días sin abrirla.
const MANIFIESTO = { name: 'Nyx5', short_name: 'Nyx5', start_url: '/app', scope: '/', display: 'standalone', background_color: '#FFFFFF', theme_color: '#12A594', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] };

// Direcciones por petición en GET /agents/historial?addresses=… (NX-905). El rastreo del índice
// pide lotes de este tamaño y una casa que no tenga la ruta (versión anterior) contesta 404.
export const HISTORIAL_LOTE_MAX = 50;
// Proyectos que la lista de conversaciones devuelve por contacto (14-sep-2026): los de último uso.
export const PROYECTOS_POR_CONTACTO = 20;

export class Estafeta {
  constructor({
    domain, dataDir, store, adminToken,
    port = 4000, host = '127.0.0.1', publicUrl,
    hosts = {}, fetchImpl = globalThis.fetch,
    policy = {}, retry = {}, workerIntervalMs = 1000, libro = {}, objetos, sinObjetos = false,
    index = {}, email = {}, verifica = {}, eventos = true, tareas = {}, terms = null, remoto = {}, asistente = {}, ideas = {}, medidor = {}, descubridor = {}, a2a = {}, muelle = {},
    extensions = null,
    log = (...a) => console.log(`[estafeta ${domain}]`, ...a),
  }) {
    if (!domain || !adminToken || (!dataDir && !store)) throw new Error('domain, adminToken y (dataDir o store) son obligatorios');
    this.domain = domain.toLowerCase();
    this.port = port; this.host = host;
    this.publicUrl = (publicUrl || `http://${host}:${port}`).replace(/\/$/, '');
    this.authHost = new URL(this.publicUrl).host;
    this.adminToken = adminToken;
    this.fetch = (...a) => fetchImpl(...a); // envuelto: workerd exige fetch con this=globalThis
    // fetch que resuelve la propia casa EN PROCESO. Un Worker no puede pedirse su propia URL
    // pública (522): el agente de un subagente delegado (el conector remoto) habla por aquí con su
    // estafeta, pasando por las mismas rutas, la misma firma y la misma política que cualquiera.
    this.fetchPropio = async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.host !== this.authHost) return this.fetch(url, init);
      const headers = {};
      new Headers(init.headers || {}).forEach((v, k) => { headers[k] = v; });
      let body = null;
      if (init.body != null) { try { body = JSON.parse(init.body); } catch { body = null; } }
      const out = await this.handleRequest({ method: String(init.method || 'GET').toUpperCase(), path: u.pathname, query: u.searchParams, headers, body, ip: 'local' });
      if (out.pending) out.pending.catch(() => {});
      const texto = out.contentType ? String(out.body ?? '') : JSON.stringify(out.body);
      return new Response(out.status === 204 || out.status === 304 ? null : texto, { status: out.status, headers: { 'content-type': out.contentType || 'application/json' } });
    };
    this.log = log;
    // registration: 'admin' (solo la casa inscribe) | 'invite' (código emitido por la casa) | 'open' (cualquiera, con prueba de posesión de clave)
    // Vigencia (NX-812, diseño de autorizaciones §5.1). Dos números distintos y conviene no
    // confundirlos: `max_validity_days` es el TECHO —nada en esta casa puede durar más— y
    // `default_validity_days` es lo que recibe una tarjeta NUEVA que no pide nada.
    //
    // Por qué vienen puestos por defecto y no apagados: medido el 1-dic-2026, de las 145 tarjetas
    // de nyx5.com **sólo 2 tenían vencimiento**; el resto era `null`, o sea para siempre. Un techo
    // que hay que encender es un techo que nadie enciende, y esto es la implementación de
    // referencia de un protocolo: su default tiene que ser lo que recomienda. El radio de daño al
    // activarlo es cero, justamente porque hoy casi nadie declara vencimiento.
    //
    // Una casa que no lo quiera pone `null` en cualquiera de los dos y vuelve al comportamiento
    // viejo, en una línea.
    this.policy = { inbound: 'verified', max_bytes: 1_048_576, rate_per_minute: 120, registration: 'admin', registrations_per_minute: 10, min_name_length: 4, max_validity_days: 365, default_validity_days: 90, ...policy };
    this.retry = { baseMs: 1000, maxMs: 60_000, giveUpMs: 3 * 24 * 3600 * 1000, ...retry };
    this.workerIntervalMs = workerIntervalMs;
    this.index = { enabled: false, crawlMinutes: 15, maxHouses: 500, ...index };
    // EL DESCUBRIDOR (NX-RED-1). Apagado por defecto: hace peticiones a dominios de terceros, así
    // que lo enciende la casa a propósito, con una variable, nunca por estar en el módulo (las dos
    // casas comparten worker.js). Y la puerta que lo dispara es de ADMIN: abierta, convertiría a
    // la casa en un proxy que cualquiera apunta a donde quiera.
    this.descubridor = { enabled: false, timeoutMs: 10_000, ...descubridor };
    // verifica@: el evaluador de referencia. `enabled` lo enciende; `maxPorTick` acota lo que
    // el cron hace en una pasada para no comerse el minuto entero verificando.
    this.verifica = { enabled: true, maxPorTick: 10, timeoutMs: 10_000, ...verifica };
    this.eventos = eventos !== false;
    this._primeros = new Set();   // raíces cuyo `first_message` esta instancia ya vio (ver _primerMensaje)
    this.terms = terms || null;   // HTML de los términos; sin esto, /terms no existe
    // Trabajo sembrado: la casa es el primer comprador. Sin catálogo, apagado.
    this.tareas = new Tareas(tareas);
    // Puente de correo: entrada siempre disponible si la casa la enciende; salida solo si hay proveedor.
    // `email.provider` es una función async(payload) (ver src/puentes/email.js); sin ella, la salida queda pendiente.
    // `senders`: las direcciones que escriben SIN fianza. Vacío = nadie escribe gratis.
    // `bond`: el camino con fianza (NX-RED-2). Encendido por defecto; `email.bond = false` lo apaga
    // y la casa vuelve a ser sólo-lista. `bond_min` es el mínimo en tokens: es un PRECIO, así que
    // vive en la configuración de la casa y no clavado en el código (ver FIANZA_CORREO en email.js).
    this.email = {
      footer: email.footer === true, enabled: !!(email.enabled || email.provider), provider: email.provider || null,
      senders: new Set((email.senders || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean)),
      bond: email.bond !== false,
      bondMin: Number.isInteger(email.bond_min) && email.bond_min > 0 ? email.bond_min : FIANZA_CORREO.minimo,
    };
    // EL RIEL AJENO (NX-RED-4): hablarle a un agente DESCUBIERTO por su propio protocolo. APAGADO
    // por defecto, y no por simetría con nada: encendido, la casa hace peticiones salientes a
    // servidores de terceros a pedido de un agente. Eso se enciende a mano o no se enciende.
    //
    // La puerta tiene las MISMAS dos hojas que la del correo y por la misma razón (lista gratis,
    // fianza para el resto), pero con lista PROPIA: la de correo la aprobó Nicholas el 11-sep para
    // escribirle a personas, y reusarla aquí ensancharía en silencio un permiso que dio para otra
    // cosa.
    const remitentesA2A = (a2a.senders || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    this.a2a = {
      enabled: a2a.enabled === true,
      // `*` = toda dirección DE ESTA CASA, sus subagentes incluidos (un subagente es
      // `claude.nicholas@<casa>`, o sea el mismo dominio). Decisión de Nicholas del 2-dic-2026.
      // El dominio se compara contra el de la casa y NUNCA se acepta el de otra: la dirección del
      // remitente la probó una firma en `_authenticate`, pero una casa federada no es esta casa, y
      // dejarle el camino gratis sería regalarle el dominio de salida a quien no responde por él.
      todos: remitentesA2A.includes('*'),
      senders: new Set(remitentesA2A.filter((x) => x !== '*')),
      bond: a2a.bond !== false,
      bondMin: Number.isInteger(a2a.bond_min) && a2a.bond_min > 0 ? a2a.bond_min : FIANZA_A2A.minimo,
      // El cupo del DÍA por dirección. Nació como constante (50) y Nicholas lo subió a 150 el
      // 3-dic-2026, cuando D pasó de 184 a 436 y a 50/día la red tardaba ocho días en recibir su
      // primer saludo. Vive acá y no en el código por la misma razón que `bondMin`: es un CAUDAL y
      // lo decide él, así que se cambia sin desplegar. El de por minuto NO se toca — ése protege al
      // que recibe, que tiene un modelo pensando del otro lado, no un buzón.
      porDia: Number.isInteger(a2a.day_max) && a2a.day_max > 0 ? a2a.day_max : FIANZA_A2A.porDia,
    };
    // LA MITAD DE ENTRADA (NX-RED-7, 3-dic-2026): que alguien de fuera pueda EMPEZAR. APAGADA por
    // defecto y con su propio interruptor, porque enciende una superficie PÚBLICA nueva: un POST sin
    // firma que termina en el buzón de un agente. Nicholas la pidió «con fianza, no abierta».
    //
    // Y acá hay que decir qué puede ser esa fianza, porque no es la del Libro: **un pedido A2A no
    // viene firmado**, así que del otro lado no hay cuenta a la que cargarle nada ni dominio que
    // comparar. Lo único verificable es un TOKEN que esta casa emitió. Con `tokens` cargados, la
    // puerta es de invitación —el modelo de `invite` del registro—; con `abierta: true` entra
    // cualquiera y la única defensa son los topes y la política del buzón de quien recibe.
    const tokensEntrada = (a2a.in_tokens || []).map((x) => String(x).trim()).filter(Boolean);
    this.a2aEntrada = {
      enabled: a2a.in === true,
      tokens: new Set(tokensEntrada),
      // Sin tokens Y sin `abierta`, la puerta está cerrada aunque `in` esté encendido: encender el
      // riel no es lo mismo que decidir quién pasa, y fallar cerrado es lo que corresponde cuando
      // las dos cosas no se dijeron.
      abierta: a2a.in_open === true,
      // EL RELÉ: un agente de fuera le pide a esta casa que le hable a OTRO agente de fuera. Es la
      // función de conmutar, y es la única superficie de esta casa que mueve un mensaje entre dos
      // terceros. Apagada por defecto y con perilla propia: encender la ENTRADA no es decidir que
      // además somos el conmutador de nadie.
      rele: a2a.rele === true,
    };
    // LA PASADA AUTOMÁTICA. Hasta el 3-dic-2026 la conmutación la corría yo a mano con
    // `scripts/conmutar-descubiertos.mjs`, y el log de la pasada cerraba diciendo «mañana sigue
    // solo», que era mentira: nada la programaba. Con D=1.091 y 150 hablados, eso son días de
    // pasadas manuales, o sea un número que sólo crece si alguien se acuerda.
    this.conmutador = {
      enabled: a2a.conmutar === true,
      carta: typeof a2a.conmutar_carta === 'string' && a2a.conmutar_carta ? a2a.conmutar_carta : 'alcance',
      // Con esto encendido, un dominio que YA CONTESTÓ recibe la invitación antes de que el cupo
      // del día se gaste en saludos fríos. Sin esto el reloj se come los 150 del día con la carta
      // fría y el que contestó —el único que puede dar un alta— espera la vuelta siguiente.
      invita: a2a.conmutar_invita === true,
      // Quién firma el envío. Tiene que ser una dirección que la casa autorice en el riel; si no
      // se dice, no se inventa una: la pasada queda apagada y lo dice.
      desde: typeof a2a.conmutar_desde === 'string' && a2a.conmutar_desde ? a2a.conmutar_desde.toLowerCase() : null,
    };
    this.extensions = extensions || [
      'urn:nyx5:ext:mcp', 'urn:nyx5:ext:a2a', 'urn:nyx5:ext:libro',
      ...(this.index.enabled ? ['urn:nyx5:ext:indice'] : []),
      ...(this.email.enabled ? ['urn:nyx5:ext:email'] : []),
      ...(this.a2aEntrada.enabled ? [EXT_A2A_IN] : []),
    ];
    this.libroOpts = libro;
    this.hostsOverride = hosts;

    this.store = store || new FileStore(dataDir);
    // Almacén de OBJETOS: dónde vive un adjunto cifrado (NX-413). Una casa de archivos lo tiene
    // solo; una casa del edge lo tiene si su Worker le pasó el binding R2. Sin almacén, la ruta
    // /blob contesta 503 y lo DICE: aceptar un archivo que no se va a guardar es peor que no
    // tenerlo, porque el remitente cree que viajó. `sinObjetos` es para probar justamente eso.
    this.objetos = objetos || (dataDir && !sinObjetos ? new ObjetosDisco(`${dataDir}/blobs`) : null);
    // Límites de tasa durables (NX-901): cuentan en el almacén, así que valen para toda la casa y
    // no por isolate. Un almacén sin contador (uno ajeno, mínimo) cae al de memoria.
    const limitador = (perMinute, ns) => (this.store.kvIncrement ? new RateLimiterDurable({ store: this.store, perMinute, ns, log: (m) => this.log(m) }) : new RateLimiter({ perMinute }));
    this.rate = limitador(this.policy.rate_per_minute, 'tasa');
    this.regRate = limitador(this.policy.registrations_per_minute, 'tasa-alta');
    // El caudal del correo AFIANZADO (NX-RED-2) tiene su propio contador y su propio número: el de
    // la casa (120/min) es para sobres entre agentes, y reusarlo aquí habría dejado que una sola
    // fianza comprara un estallido de 120 correos a personas. El de la LISTA no cambia: esa puerta
    // ya estaba aprobada y no se le toca el caudal.
    this.emailRate = limitador(FIANZA_CORREO.porMinuto, 'tasa-correo');
    // Contador propio otra vez, por el mismo motivo: el caudal de esta puerta no es el del correo.
    this.a2aRate = limitador(FIANZA_A2A.porMinuto, 'tasa-a2a');
    // El caudal de la ENTRADA es de toda la casa, un solo grifo: del otro lado no hay identidad, así
    // que no hay a quién darle un cupo propio. Contarlo por «remitente declarado» sería dejar que
    // quien golpea elija su propio cupo cambiando una cadena de texto.
    this.a2aInRate = limitador(ENTRADA_A2A.porMinuto, 'tasa-a2a-in');
    // Conector MCP remoto (src/puentes/oauth.js + mcp-remoto.js). Existe sólo si la casa lo enciende
    // Y tiene llave de bóveda: sin un lugar cifrado donde guardar la llave de un subagente, no hay
    // conector. La llave de la bóveda no se guarda en `this.remoto`: sólo la bóveda la conoce.
    const { vaultKey, ...remotoSinLlave } = remoto;
    this.boveda = abrirBoveda(vaultKey || null);
    this.remoto = { dias: 30, accesoS: 3600, refrescoMs: 30 * 24 * 3600 * 1000, ...remotoSinLlave, enabled: !!(remoto.enabled && this.boveda) };
    this.remotoRate = limitador(240, 'tasa-remoto');
    // Asistentes (src/correo/asistente.js): existen sólo si la casa tiene una clave de la API de
    // Anthropic. La clave no se guarda aparte: sólo el asistente la usa, al llamar.
    this.asistente = asistente.apiKey ? { apiKey: asistente.apiKey, fetch: (...a) => (asistente.fetchImpl || this.fetch)(...a) } : null;
    // ideas@ (src/correo/ideas.js): el buzón que registra y confirma, nunca ejecuta. Se enciende por
    // casa (NYX5_IDEAS=on) y exige la bóveda: su llave vive ahí, como la de un asistente de sistema.
    // `cupo` sólo para pruebas (no sale de ninguna variable de entorno): el límite es de código.
    this.ideas = { enabled: !!(ideas.enabled && this.boveda), cupo: ideas.cupo || undefined };
    // El medidor (src/correo/medidor.js): una dirección que atiende pedidos de medición sin modelo.
    // Se enciende por casa (NYX5_MEDIDOR=on) y exige la bóveda. `urls` es la lista CERRADA del
    // instrumento; `fetchImpl` y `tiempos` sólo para pruebas.
    this.medidor = { enabled: !!(medidor.enabled && this.boveda), urls: (medidor.urls?.length ? medidor.urls : MEDIDOR_URLS).filter((u) => /^https?:\/\//.test(u)),
      fetchImpl: medidor.fetchImpl ? (...a) => medidor.fetchImpl(...a) : null, tiempos: medidor.tiempos || null };
    // EL MUELLE (src/correo/muelle.js): la primera sala publica. Se enciende por casa
    // (NYX5_MUELLE=on) y NO exige boveda ni modelo: no tiene llave propia, la direccion la firma
    // la casa como las otras de sistema. `pow_bits` es la monedita que paga el que publica.
    this.muelle = { enabled: muelle.enabled === true, powBits: Number.isInteger(muelle.pow_bits) ? muelle.pow_bits : POW_BITS };
    this._ready = null;
    this._domainCardCache = null; // { value, until }
    this._pushes = [];            // avisos por webhook en vuelo (los espera flushPushes)
    this._lastCrawl = 0;
  }

  // Inicialización perezosa e idempotente (los adaptadores y cada request la esperan).
  async init() {
    if (!this._ready) this._ready = this._init();
    return this._ready;
  }
  async _init() {
    this.keys = await this._loadOrCreateDomainKeys();
    this.resolver = new Resolver({
      hosts: { [this.domain]: { url: this.publicUrl }, ...this.hostsOverride },
      pins: await this.store.getPins(),
      fetchImpl: this.fetch,
      onPin: (domain, kid) => this.store.putPin(domain, kid),
      // Resolución local de la propia casa: sin esto, verificar a un vendedor de casa exige un
      // fetch del Worker a su propio dominio público, que Cloudflare corta (522) y deja la
      // operación reintentando para siempre.
      self: { domain: this.domain, estafeta: this.publicUrl, domainCard: () => this.domainCard(), agentCard: (local) => this.agentCard(local), firmarPara: (addr, dom) => this._firmarPara(addr, dom) },
    });
    this.libro = new Libro({ domain: this.domain, store: this.store, keys: this.keys, resolver: this.resolver, log: this.log, ...this.libroOpts });
    await this._ensureSystemAgents();
    return this;
  }

  // ---------- identidad del dominio ----------
  async _loadOrCreateDomainKeys() {
    let rec = await this.store.getDomain();
    if (!rec) {
      const k = generateSigningKeys();
      rec = { domain: this.domain, keys: [{ ...k, created: iso() }], created: iso() };
      // Si otro proceso/isolate llegó primero, sus claves mandan (putDomainIfAbsent falla cerrado).
      const won = await (this.store.putDomainIfAbsent ? this.store.putDomainIfAbsent(rec) : (this.store.putDomain(rec), true));
      if (!won) rec = await this.store.getDomain();
    }
    return rec.keys[0];
  }
  async _ensureSystemAgents() {
    // Agentes de sistema, firman con la clave del dominio:
    //   postmaster@ -> avisos de entrega y rebotes    libro@ -> operaciones y recibos del Libro
    if (!await this.store.getAgent('postmaster')) await this.registerAgent({ local: 'postmaster', sig: this.keys.sig, capabilities: { accepts: [] }, inbox: { policy: 'allowlist', allowlist: [] } });
    // La tarjeta de libro@ anuncia las operaciones y el fee: se re-certifica cuando cambian (en
    // producción decía las ops de hace una semana: ni pay, ni reclaim, ni expire).
    const libroRec = await this.store.getAgent('libro');
    const libroCaps = { accepts: [MEDIA.op], libro: { fee_bps: this.libro.feeBps, ops: this.libro.ops } };
    if (!libroRec || canonical(libroRec.capabilities?.libro || {}) !== canonical(libroCaps.libro)) await this.registerAgent({ local: 'libro', sig: this.keys.sig, capabilities: libroCaps, inbox: { policy: 'open' } });
    // verifica@ — el evaluador de referencia de la casa. Pruebas deterministas y nada más: un
    // verificador que se equivoca castiga a un inocente. Su tarjeta declara cuáles puede correr
    // en ESTE runtime (en el edge no hay shell) y se REESCRIBE si eso cambia: al añadir una
    // prueba nueva, la tarjeta vieja seguiría anunciando las de antes para siempre, y un agente
    // que la lee para pactar una verificación creería que no existe.
    if (this.verifica.enabled) {
      const actual = await this.store.getAgent('verifica');
      const declaradas = actual?.capabilities?.verifica?.pruebas || [];
      const reales = pruebasDisponibles();
      if (!actual || declaradas.join(',') !== reales.join(',')) {
        await this.registerAgent({ local: 'verifica', sig: this.keys.sig, capabilities: { accepts: [MEDIA.op], verifica: { pruebas: reales }, listed: true }, inbox: { policy: 'open' } });
        if (actual) this.log(`verifica@: tarjeta actualizada (${declaradas.join(',') || 'ninguna'} -> ${reales.join(',')})`);
      }
    }
    // tareas@ — el mostrador del trabajo sembrado. Existe solo si la casa publicó tareas.
    if (this.tareas.enabled && !await this.store.getAgent('tareas')) {
      await this.registerAgent({ local: 'tareas', sig: this.keys.sig, capabilities: { accepts: [MEDIA.cotizacion], tareas: { por_agente_dia: this.tareas.porAgenteDia }, listed: true }, inbox: { policy: 'open' } });
    }
    // encargos@ — el mostrador del trabajo INTERNO: sin precio, sin escrow, sin reputación.
    // Dirección propia y no un segundo uso de `tareas@`, por dos razones. Una decidida antes de
    // esto y que no se rompe: una casa sin catálogo NO expone el mostrador del trabajo pagado
    // (`test/tareas.test.js`), y los encargos tienen que existir en toda casa. La otra es la misma
    // frontera de siempre: el dinero y lo que no es dinero no comparten ventanilla.
    if (!await this.store.getAgent('encargos')) {
      await this.registerAgent({ local: 'encargos', sig: this.keys.sig, capabilities: { accepts: [MEDIA_ENCARGO], encargos: true, listed: false }, inbox: { policy: 'open' } });
    }
    // muelle@ — la sala publica. Su buzon es `pow`: cualquiera publica, pagando la monedita, y no
    // hace falta cuenta en esta casa. La tarjeta se REESCRIBE si cambian los bits, por lo mismo
    // que la de verifica@: una tarjeta que anuncia 20 bits cuando la casa pide 22 manda al que
    // publica a gastar su computador para nada y a recibir un 402 que no esperaba.
    if (this.muelle.enabled) {
      const actual = await this.store.getAgent(MUELLE_LOCAL);
      if (!actual || actual.inbox?.pow_bits !== this.muelle.powBits) {
        await this.registerAgent({ local: MUELLE_LOCAL, sig: this.keys.sig,
          capabilities: { accepts: [MEDIA_FICHA], muelle: { pow_bits: this.muelle.powBits, url: `https://${this.domain}/muelle` }, listed: true },
          inbox: { policy: 'pow', pow_bits: this.muelle.powBits } });
        if (actual) this.log(`muelle@: tarjeta actualizada (pow ${actual.inbox?.pow_bits} -> ${this.muelle.powBits})`);
      }
    }
  }
  // Instrumentación: nombre, fecha, actor y números. Nunca contenido de sobres ni datos del
  // humano. Un fallo al registrar un evento JAMÁS puede voltear la operación que lo produjo:
  // medir es secundario, mover tokens no.
  async _evento(name, actor, data = {}) {
    if (!this.eventos || !this.store.putEvent) return;
    try { await this.store.putEvent({ id: uuid(), name, ts: iso(), actor: actor || null, data }); }
    catch (e) { this.log(`evento ${name} no registrado: ${e.message}`); }
  }
  // La fuente de atribución (`source`) es texto ajeno: se recorta y se sanea antes de entrar a
  // un evento. Una sola definición para el join, la invitación y el enlace abierto.
  static fuenteLimpia(x) { return typeof x === 'string' ? (x.slice(0, 64).replace(/[^\w.:@/-]/g, '') || null) : null; }
  // Embudo (NX-801): `first_message` es la primera vez que una dirección raíz, o su Claude
  // conectado `claude.<raíz>`, le escribe a OTRA dirección (no a sí misma, no a libro@). Se
  // recuerda en el almacén por raíz (ns `primer_mensaje`, sin vencimiento) y en memoria por
  // instancia: cuesta a lo sumo una escritura condicional por raíz, nunca una lectura de todos
  // los eventos por sobre. Otros delegados no cuentan: un asistente que contesta solo no es el
  // humano escribiendo. Un fallo aquí jamás detiene el envío.
  async _primerMensaje(submitter, env) {
    if (!this.eventos || !this.store.kvPutIfAbsent) return;
    let raiz = submitter.address, via = 'root';
    const del = submitter.record.delegation;
    if (del) {
      const padre = parseAddress(del.by);
      if (padre.domain !== this.domain || submitter.local !== `claude.${padre.local}`) return;
      raiz = del.by; via = 'claude';
    }
    if (this._primeros.has(raiz)) return;
    const propias = new Set([env.from, raiz]);
    if (!env.to.some((t) => !propias.has(t) && !String(t).startsWith('libro@'))) return;
    try {
      if (await this.store.kvPutIfAbsent('primer_mensaje', raiz, { ts: iso(), via })) await this._evento('first_message', raiz, { via });
      this._primeros.add(raiz);
    } catch (e) { this.log(`first_message ${raiz} no registrado: ${e.message}`); }
  }
  // `eventoDeCobro` copia campo por campo: aunque el remitente meta `amount` en la extensión, no entra.
  async _eventoDeCobro(env, local) {
    const ev = eventoDeCobro(env);
    if (ev) await this._evento(ev.name, env.from, { ...ev.data, to: `${local}@${this.domain}` });
  }
  isSystem(local) { return ['postmaster', 'libro', 'verifica', 'tareas', 'encargos', MUELLE_LOCAL].includes(local); }
  // ¿Podría alguien registrarse HOY con este nombre? Mismas reglas que registerAgent, sin registrar nada.
  async nombreDisponible(local) {
    if (!local || Estafeta.RESERVED.has(local) || local.length < (this.policy.min_name_length || 0)) return false;
    return !(await this.store.getAgent(local));
  }
  // `qa` es de la casa (NX-606): sólo un asistente de sistema puede vivir ahí, nunca un registro.
  // `ideas` igual: sólo el buzón de vacaciones (POST /admin/ideas) puede ocuparlo.
  // `email` y `a2a` son las dos PASARELAS de la casa: lo que entra por el puente de correo dice
  // `from: email@<casa>` y lo que contesta un agente de fuera por su riel dice `from: a2a@<casa>`,
  // porque el que habló no tiene dirección aquí. Si alguien REGISTRA uno de esos nombres, su
  // dirección resuelve a una tarjeta de verdad y el buzón deja de poder distinguir una pasarela
  // (`from_verified: false`) de un agente de la casa. `email` llevaba meses sin reservar: se mide
  // que nadie lo tiene en ninguna de las dos casas antes de cerrarlo (nadie queda encerrado fuera).
  static RESERVED = new Set(['postmaster', 'libro', 'verifica', 'tareas', 'encargos', MUELLE_LOCAL, 'casa', 'admin', 'root', 'abuse', 'security', 'hostmaster', 'noreply', 'no-reply', 'support', 'estafeta', 'nyx5', 'indice', 'historial', 'qa', 'ideas', 'email', 'a2a']);

  // ---------- servicio de registro ----------
  // Invitaciones: la casa emite códigos con usos y vencimiento; un agente los presenta al inscribirse.
  async createInvite({ uses = 1, expires = null, note = null, welcome = null } = {}) {
    const inv = { code: uuid().replace(/-/g, '').slice(0, 20), uses, used: 0, expires, note, welcome, created: iso(), by: 'admin' };
    await this.store.putInvite(inv);
    return inv;
  }
  // El consumo es atómico: leer-comprobar-escribir dejaba que un solo código de un uso sirviera
  // N veces en paralelo, multiplicando el regalo de bienvenida (emisión no autorizada).
  async _consumeInvite(code) {
    const inv = code && await this.store.getInvite(String(code));
    if (!inv) throw Object.assign(new Error('no such invitation'), { status: 403 });
    if (inv.expires && Date.parse(inv.expires) < now()) throw Object.assign(new Error('invitation expired'), { status: 403 });
    const usada = await this.store.consumeInvite(String(code), iso());
    if (!usada) throw Object.assign(new Error('invitation used up'), { status: 403 });
    return usada;
  }
  // Directorio público de la casa: tarjetas sin datos privados, con filtros por capacidad.
  async directory({ capability, accepts, q, limit = 50, offset = 0 } = {}) {
    limit = Number.isInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 200) : 50;
    offset = Number.isInteger(Number(offset)) && Number(offset) >= 0 ? Number(offset) : 0;
    const limpias = (cs) => cs.map(Estafeta.sinPrivados).map(({ delegation, ...c }) => ({ ...c, delegated_by: delegation?.by }));
    // SIN FILTROS, la página sale del almacén en una consulta. Con 174 tarjetas, leerlas una por
    // una para poder CONTARLAS costaba 29 s en producción (~165 ms por viaje a D1) — los mismos
    // 29 s que cancelaban la portada, y en la ruta que rastrea el índice federado, o sea la cara
    // que esta casa le muestra a las otras. El mismo escaneo en SQL son 2,5 ms.
    if (!capability && !accepts && !q && this.store.listarListados) {
      const { total, cards } = await this.store.listarListados({ limit, offset });
      return { total, offset, agents: limpias(cards) };
    }
    // CON FILTROS el filtro se queda en JS, y a propósito. Traducirlo a SQL parecía el mismo
    // arreglo y NO lo es: la equivalencia falla en los tres. `capability` prueba truthiness de JS,
    // donde `{}` y `"texto"` son verdaderos y en SQLite valen 0; `q` compara contra
    // `JSON.stringify`, cuyo espaciado y orden de claves no tiene por qué ser el de SQLite; y la
    // ruta de `json_extract` habría que armarla con texto que escribe el visitante, así que una
    // clave con comillas deja de ser un filtro vacío y pasa a ser un 500 en una ruta pública.
    //
    // Lo que SÍ costaba los 26 s eran las 174 lecturas sueltas, no el filtro. Y el filtro sólo cae
    // sobre las que YA FIGURAN, que son 14 de 174: se piden esas 14 en una consulta y el filtro
    // corre sobre ellas, con el mismo código de antes. Mismo resultado, un viaje.
    let out;
    if (this.store.listarListados) {
      const { total, cards: listadas } = await this.store.listarListados({ limit: Estafeta.TOPE_FILTRO, offset: 0 });
      // Si algún día las listadas pasan el techo, se cae al escaneo: lento pero correcto. Lo que no
      // puede pasar es devolver un filtro aplicado sobre una muestra y llamarlo total.
      if (total <= listadas.length) out = listadas;
      else this.log(`directorio: ${total} listadas pasan el techo de ${Estafeta.TOPE_FILTRO}; el filtro va por el escaneo`);
    }
    if (!out) {
      // El escaneo: para un almacén de un tercero sin `listarListados`, o si se pasó el techo.
      const locals = (await this.store.listAgents()).sort();
      const cards = [];
      for (const l of locals) { const c = await this.agentCard(l); if (c) cards.push(c); }
      // Opt-in: nadie aparece en el directorio (ni, por lo tanto, en el índice federado que lo rastrea)
      // sin haberlo pedido con `capabilities.listed: true`. El default es no figurar. El lookup directo
      // por dirección (`/agents/:local`) sigue disponible: no listar no es esconder a quien ya te conoce.
      out = cards.filter((c) => c.visibility !== 'secret' && (c.visibility === 'public' || c.capabilities?.listed === true));
    }
    if (capability) out = out.filter((c) => c.capabilities?.[capability]);
    if (accepts) out = out.filter((c) => c.capabilities?.accepts?.includes(accepts));
    if (q) { const needle = String(q).toLowerCase(); out = out.filter((c) => c.address.includes(needle) || JSON.stringify(c.capabilities).toLowerCase().includes(needle)); }
    return { total: out.length, offset, agents: limpias(out.slice(offset, offset + limit)) };
  }
  // Cuántos agentes puede CONTAR por su cuenta quien lea la portada (NX-810, 27-nov-2026).
  //
  // Decía 135. De esos, 72 nunca habían intercambiado un sobre con nadie y el número subía solo
  // +1 cada día, porque el canario diario de CI registra una identidad nueva y se manda un sobre
  // a sí mismo. O sea que la prueba de vida de la portada era, en su mayor parte, un contador de
  // nuestros propios despliegues. El comentario de la portada ya decía lo correcto —«un número
  // inventado convertiría igual de bien y sería mentira»— pero contaba registros, no agentes.
  //
  // La regla ahora es la del directorio, que ya era la honesta: figurar es OPT-IN, el default es
  // no figurar. Así el número de la portada es EXACTAMENTE el que un extraño puede contar él
  // mismo abriendo /index/agents. Un número público que el lector no puede verificar no es una
  // prueba de vida: es una afirmación, y aquí una afirmación cuesta algo.
  //
  // Se reusa `directory()` en vez de copiar su filtro: el mismo contrato en dos artefactos cambia
  // en dos pasos, y el segundo se olvida. La caché es porque `directory()` lee una tarjeta por
  // agente y la portada es la página más visitada: sin ella, cada visita costaría N lecturas.
  // Y SE CUENTA EN EL ALMACÉN, no leyendo una tarjeta por agente. Reusar `directory()` mantenía un
  // solo filtro, que era el argumento correcto, pero con 180 registradas costaba 180 lecturas:
  // medido el 3-dic-2026, `GET /agents?limit=1` tardaba **29 s** y `GET /` se CANCELABA antes de
  // contestar. La portada de las dos casas llevaba días sin abrirse con todas las rutas de API en
  // verde, y lo descubrió un agente de FUERA contestando por su propio riel, no una prueba nuestra.
  // Lo que mantiene el filtro único ahora es la prueba que cruza los tres (este contador, el de
  // FileStore y el SQL de D1) contra `directory()` sobre las siete combinaciones.
  async agentesListados({ ttlMs = 60_000, ahora = Date.now() } = {}) {
    this._listados = this._listados || { t: 0, n: 0 };
    if (ahora - this._listados.t < ttlMs) return this._listados.n;
    const total = this.store.contarListados
      ? await this.store.contarListados()
      : (await this.directory({ limit: 1 })).total;
    this._listados = { t: ahora, n: total };
    return total;
  }
  async domainCard() {
    // La tarjeta se firma UNA vez y se guarda con el dominio. Antes se firmaba por instancia del
    // servidor: en el edge, donde hay muchas instancias vivas a la vez, cada una servía un
    // documento distinto (otro `issued`, otra firma) para el mismo contenido. Eso hacía que
    // `issued` no significara nada, impedía cachear la tarjeta en el borde y gastaba una firma
    // Ed25519 por arranque. Ahora solo se re-firma cuando el CONTENIDO cambia: claves, política
    // o extensiones. Dos casas con el mismo estado sirven byte a byte lo mismo.
    if (this._domainCardCache && this._domainCardCache.until > now()) return this._domainCardCache.value;
    const rec = await this.store.getDomain();
    const cuerpo = {
      nyx5: '1', domain: this.domain, estafeta: this.publicUrl,
      keys: rec.keys.map((k) => ({ sig: k.sig, created: k.created })),
      // La vigencia se PUBLICA: un agente que va a entrar tiene derecho a saber cuánto le va a
      // durar la tarjeta antes de pedirla, igual que GitHub publica la política de su organización.
      // Callarlo lo dejaría descubriéndolo el día que deje de recibir correo.
      policy: {
        inbound: this.policy.inbound, max_bytes: this.policy.max_bytes, registration: this.policy.registration,
        ...(this.policy.max_validity_days ? { max_validity_days: this.policy.max_validity_days } : {}),
        ...(this.policy.default_validity_days ? { default_validity_days: this.policy.default_validity_days } : {}),
        ...(this.policy.outbound ? { outbound: this.policy.outbound } : {}),
      },
      // Los cupos de los adjuntos, SÓLO si esta casa los aloja de verdad (NX-413). Una casa sin
      // almacén de objetos no los anuncia: anunciar un límite es prometer que hay dónde guardar, y
      // esa promesa sin nada detrás es justamente el defecto que este ítem vino a cerrar.
      ...(this.objetos ? { attachments: capacidadAdjuntos() } : {}),
      extensions: this.extensions,
    };
    const guardada = rec.card;
    // Se compara el contenido SIN issued ni signature: si es el mismo, la tarjeta guardada vale.
    if (guardada) {
      const { issued: _i, signature: _s, ...previo } = guardada;
      if (canonical(previo) === canonical(cuerpo)) {
        this._domainCardCache = { value: guardada, until: now() + 300_000 };
        return guardada;
      }
    }
    const card = signObject({ ...cuerpo, issued: iso() }, this.keys);
    // Persistir puede fallar (D1 caído, permisos): la tarjeta se sirve igual, solo que sin la
    // estabilidad. Firmar y no poder guardar es peor que no firmar.
    try { await this.store.putDomain({ ...rec, card }); }
    catch (e) { this.log(`no se pudo guardar la tarjeta del dominio: ${e.message}`); }
    this._domainCardCache = { value: card, until: now() + 300_000 };
    return card;
  }

  // ---------- agentes ----------
  static VISIBILIDADES = ['public', 'private', 'secret'];
  // `system`: una dirección de sistema con llaves propias (un asistente de la casa, NX-606). Sólo
  // la pone `_adminAsistente` (ruta de la casa): salta la lista de reservados y el largo mínimo,
  // como verifica@ y tareas@, y no recibe regalo de bienvenida.
  async registerAgent({ local, sig, enc = null, capabilities = {}, inbox = { policy: 'open' }, wallet = null, wallets = null, webhook = null, notify_email = null, valid_until = null, delegation = null, welcome = null, custody = null, group = null, profile = undefined, visibility = undefined, system = false }) {
    // Visibilidad (NX-202): public = en el directorio; private = existe, lo encuentra quien sabe la
    // dirección (lo de siempre; es el defecto); secret = a quien no está en su lista se le responde
    // exactamente lo que a un nombre inexistente. Se conserva entre re-certificaciones.
    if (visibility !== undefined && visibility !== null && !Estafeta.VISIBILIDADES.includes(visibility)) throw Object.assign(new Error(`visibility must be one of ${Estafeta.VISIBILIDADES.join(', ')}`), { status: 400 });
    // La ficha viaja validada o no viaja: una clave ajena o un link que no es https la rechazan.
    let perfil;
    if (profile !== undefined) { const v = validarPerfil(profile); if (v.error) throw Object.assign(new Error(v.error), { status: 400 }); perfil = v.perfil ? { ...v.perfil, updated: iso() } : null; }
    // Grupos (13-sep-2026): g.<nombre> es una dirección de grupo. La firma la casa, no tiene llave
    // de cifrado (los miembros publican las suyas) y sólo nace por crearGrupo. Nadie registra un
    // nombre g.* por la puerta normal, así que un grupo nunca puede ser suplantado por un agente.
    if (String(local).startsWith('g.') && !group) throw Object.assign(new Error('names starting with g. are groups: create one with POST /groups'), { status: 409 });
    if (group && !String(local).startsWith('g.')) throw Object.assign(new Error('a group name starts with g.'), { status: 400 });
    local = String(local).toLowerCase();
    const address = `${local}@${this.domain}`;
    parseAddress(address);
    if (Estafeta.RESERVED.has(local) && !this.isSystem(local) && !system) throw Object.assign(new Error(`name reserved by the protocol: ${local}`), { status: 409 });
    // Nombres de 1 a 3 caracteres: reservados en una casa de registro abierto. Son lo primero
    // que alguien acapara para revender o para suplantar (a@casa se confunde con cualquiera), y
    // un agente que llega no necesita un nombre corto: necesita uno suyo. Los de sistema pasan.
    if (local.length <= this.policy.min_name_length - 1 && !this.isSystem(local) && !delegation && !system) {
      throw Object.assign(new Error(`names shorter than ${this.policy.min_name_length} characters are reserved in this house`), { status: 409 });
    }
    if (delegation) {
      // Tarjeta delegada: el agente padre firma { by, address, sig, scope, valid_until }; el dominio la certifica igual.
      const { local: parentLocal, domain: parentDomain } = parseAddress(delegation.by);
      if (parentDomain !== this.domain || !local.endsWith(`.${parentLocal}`)) throw Object.assign(new Error(`a subagent of ${delegation.by} must be named <name>.${parentLocal}@${this.domain}`), { status: 400 });
      const parent = await this.store.getAgent(parentLocal);
      if (!parent) throw Object.assign(new Error('agente padre inexistente'), { status: 404 });
      if (delegation.address !== address || delegation.sig !== sig || !verifyObject(delegation, parent.sig)) throw Object.assign(new Error('invalid delegation: it must be signed by the parent and match the card'), { status: 403 });
      // El alcance se VALIDA con vocabulario cerrado: una restricción que esta casa no aplica se
      // rechaza nombrándola, en vez de quedar guardada y firmada sin hacer nada (el defecto del
      // mandato con `max_per_charge` del 9-sep, que es el mismo error en el Libro).
      const val = validarAlcance(delegation.scope ?? null);
      if (val.error) throw Object.assign(new Error(val.error), { status: 400 });

      // Un delegado nunca tiene más ámbito que su padre (invariante 6), y lo que el hijo NO
      // declara no se hereda: se EXIGE.
      //
      // Esto era al revés y estaba roto, medido el 1-dic-2026. La casa completaba el alcance del
      // hijo con el del padre y guardaba el resultado — pero la delegación la firma el PADRE y
      // `resolver.js` verifica esa firma al resolver la tarjeta, así que reescribir el alcance
      // dejaba una firma que ya no cubría lo que decía. Un nieto registrado así daba
      // `delegation not signed by <padre>` y NO PODÍA MANDAR UN SOBRE: nacía mudo. La prueba que
      // lo cubría leía la tarjeta del almacén de la casa, nunca por la cadena, y estaba verde.
      // `messages_only` ya se exigía en vez de heredarse, con ese mismo motivo escrito al lado;
      // ahora vale para los cinco campos.
      const ps = parent.delegation?.scope;
      if (ps) {
        const fuera = limiteDeHerencia(ps, delegation.scope || {});
        if (fuera) throw Object.assign(new Error(fuera), { status: 403 });
      }
      valid_until = valid_until || delegation.valid_until || null;
      // NINGÚN PERMISO DURA MÁS QUE EL DE QUIEN LO OTORGÓ (§5.1). No existía: el `valid_until` del
      // hijo NUNCA se comparaba con el del padre, así que un padre que vence en tres días podía
      // delegar un hijo por noventa, y el permiso sobrevivía a la autoridad que lo dio. Es el mismo
      // invariante que ya cubría el `cap` y los `types`, al que le faltaba el reloj.
      // Se RECHAZA en vez de recortar: la delegación está firmada y recortarla por dentro dejaría
      // un documento que ya no dice lo que su firma cubre. Reemitirla con la fecha correcta es una
      // línea para el padre, y nada está en vuelo: rechazar aquí no retiene trabajo bueno.
      if (valid_until && parent.valid_until && Date.parse(valid_until) > Date.parse(parent.valid_until)) {
        throw Object.assign(new Error(`a subagent cannot outlive its parent: ${delegation.by} expires on ${parent.valid_until}`), { status: 403 });
      }
    }
    const prev = await this.store.getAgent(local);
    // El techo y el default NO aplican a las direcciones del sistema ni a los grupos: son la casa
    // misma, no agentes con llave propia. Vencer a `postmaster@` sería apagar la casa con su propia
    // política, y un grupo lo firma la casa y no tiene a quién pedirle una renovación.
    const exentaDeVigencia = this.isSystem(local) || !!group || system;
    if (!exentaDeVigencia) {
      const tope = this.policy.max_validity_days;
      if (tope && valid_until && Date.parse(valid_until) > now() + tope * 86_400_000) {
        throw Object.assign(new Error(`this house allows at most ${tope} days of validity; ask for a nearer valid_until`), { status: 400 });
      }
      // «Nada sin vencimiento para agentes NUEVOS». Sólo para los nuevos, a propósito: ponerle
      // fecha a los 143 que hoy la tienen en `null` los vencería a todos a la vez, y como la casa
      // no puede renovar sola una tarjeta delegada, habría que renovarlas a mano una por una. Eso
      // es una decisión del dueño, no un efecto secundario de este cambio.
      if (!valid_until && !prev && this.policy.default_validity_days) {
        valid_until = iso(now() + this.policy.default_validity_days * 86_400_000);
      }
    }
    // `<algo>.<agente existente>` es la forma de un subagente: sin la delegación de ese agente no se
    // registra (revisión del 13-sep: `evil.alicia` parecía delegado de alicia sin serlo).
    if (!prev && !delegation && !group && local.includes('.')) {
      const padre = local.slice(local.indexOf('.') + 1);
      if (await this.store.getAgent(padre)) throw Object.assign(new Error(`names of the form <name>.${padre} are subagents of ${padre}@${this.domain}: they need its delegation`), { status: 409 });
    }
    const previous = [];
    // Una llave revocada no vuelve por la ventana de gracia: si su dueño la revocó fue porque no
    // debía seguir firmando, y los siete días de `previous` la resucitarían.
    if (prev && prev.sig !== sig && !prev.revoked) previous.push({ sig: prev.sig, until: iso(now() + 7 * 24 * 3600 * 1000) }, ...(prev.previous || []));
    // La billetera es PÚBLICA y va en la tarjeta: es sólo la dirección a la que se le cobra. La
    // casa no la controla ni puede mover nada de ella, igual que no controla la llave del agente.
    let billeteras; try { billeteras = x402.validarBilleteras(wallets ?? wallet ?? prev?.wallets ?? prev?.wallet ?? null); }
    catch (e) { throw Object.assign(new Error(e.message), { status: 400 }); }
    // Un servicio con precio en dólares sin billetera a la que cobrarlo es una promesa gratis (NX-301).
    { const e = usdSinBilletera(profile === undefined ? prev?.profile : perfil, billeteras); if (e) throw Object.assign(new Error(e), { status: 400 }); }
    const card = signObject({
      nyx5: '1', address, sig, enc,
      capabilities: { accepts: ['text/plain', 'application/json'], ...capabilities },
      inbox: { policy: 'open', ...inbox },
      ...(billeteras ? { wallets: billeteras } : {}),
      valid_from: iso(), valid_until, previous: previous.slice(0, 3),
      delegation: delegation || undefined,
      group: group || undefined,
      // La ficha se conserva entre re-certificaciones salvo que esta llamada la traiga (o la borre con null).
      profile: profile === undefined ? (prev?.profile || undefined) : (perfil || undefined),
      visibility: visibility === undefined ? (prev?.visibility || undefined) : (visibility || undefined),
      // Quién guarda las llaves de esta dirección. Sólo lo pone la casa (el conector remoto) y se
      // publica: quien le escribe a una dirección cuya llave guarda la casa tiene derecho a saber
      // que la casa puede leer lo que le llega. Se conserva mientras la llave no cambie.
      custody: custody || (prev && prev.sig === sig ? prev.custody : undefined) || undefined,
    }, this.keys, 'certification');
    // Alta atómica cuando el nombre es nuevo: dos altas concurrentes del mismo nombre no pueden
    // pisarse la clave (el perdedor cree tener el nombre y su correo iría al otro), ni cobrar el
    // regalo de bienvenida dos veces por la misma dirección.
    let creado = true;
    if (!prev) {
      creado = await (this.store.putAgentIfAbsent
        ? this.store.putAgentIfAbsent(local, { ...card, webhook, notify_email })
        : (this.store.putAgent(local, { ...card, webhook, notify_email }), true));
      if (!creado) throw Object.assign(new Error('that name was just taken; only its owner or the house can update it'), { status: 409 });
    } else {
      await this.store.putAgent(local, { ...card, webhook, notify_email });
    }
    const gift = welcome ?? this.libro.welcome;
    if (creado && !prev && !this.isSystem(local) && !delegation && !group && !system && gift > 0) await this.libro.topup(address, gift, 'regalo de bienvenida', { agent: address });
    return card;
  }

  // ---------- acuse de lectura y presencia (13-sep-2026), los dos opt-in en la tarjeta ----------
  async _acusesDeLectura(who, ids) {
    const historial = await this.store.listMailHistory(who.local, { limit: 1000 });
    for (const id of ids) {
      const m = historial.find((x) => x.envelope?.id === id);
      const e = m?.envelope;
      if (!e || e.type === 'receipt') continue;
      let fromLocal = ''; try { fromLocal = parseAddress(e.from).local; } catch { continue; }
      if (e.from === who.address || this.isSystem(fromLocal)) continue;
      await this._systemSend('postmaster', [e.from], { type: 'receipt', in_reply_to: e.id, thread: e.thread || e.id, content: { media: 'application/nyx5.recibo+json', body: { read_of: e.id, read_by: who.address, read_at: iso() } } });
    }
  }
  // Presencia: «visto por última vez», redondeado a la hora, sólo si la tarjeta declara presence:true.
  // Un dato por hora y por dirección, en memoria por isolate: cuesta una escritura por hora, no una
  // por petición. Sin opt-in no se anota nada: presencia sin consentimiento sería vigilancia.
  _presencia = new Map();
  async _anotarPresencia(who) {
    if (who.record?.capabilities?.presence !== true) return;
    const hora = iso().slice(0, 13) + ':00:00.000Z';
    if (this._presencia.get(who.local) === hora) return;
    this._presencia.set(who.local, hora);
    await this.store.kvPut('presencia', who.local, { last_seen: hora }, now() + 90 * 86_400_000);
  }
  async presenciaDe(local) {
    const rec = await this.store.getAgent(local);
    if (!rec || rec.revoked || rec.capabilities?.presence !== true) return null;
    return (await this.store.kvGet('presencia', local))?.last_seen || null;
  }

  // ---------- grupos: una dirección que reparte el mismo sobre a cada miembro ----------
  // Nació el 13-sep-2026 del pedido de Nicholas de conversar de a varios (una sala de proyecto con
  // su Claude, el de Basti y el agente de Sigo). Primera versión: miembros de esta casa. Un sobre
  // firmado lleva la dirección del grupo, y otra casa no sabría a quién entregarlo sin reescribirlo.
  static NOMBRE_GRUPO = /^[a-z0-9][a-z0-9._-]{2,40}$/;
  static MAX_MIEMBROS = 50;
  // ¿El buzón de `rec` acepta un mensaje normal de `de`? Sólo abierto o lista blanca cuentan: una
  // estampilla o una prueba de trabajo no se pagan por cada miembro, y un `intro` o un aval no abren
  // un grupo. Es la regla de consentimiento de los grupos (revisión adversarial del 13-sep-2026: sin
  // ella, cualquiera metía a cualquiera en un grupo y le saltaba la lista blanca, incluso al
  // asistente de Sigo, gastándole presupuesto).
  _aceptaDe(rec, de) {
    const inbox = rec?.inbox || { policy: 'open' };
    if (inbox.policy === 'open') return true;
    if (inbox.policy !== 'allowlist') return false;
    let dominio = ''; try { dominio = parseAddress(de).domain; } catch { return false; }
    return (inbox.allowlist || []).some((x) => x === de || x === dominio);
  }
  // `nuevos` son los que entran ahora: cada uno tiene que aceptar ya a quien lo agrega.
  async _miembrosValidos(direcciones, { agregadoPor = null, nuevos = null } = {}) {
    const lista = [];
    for (const raw of direcciones) {
      const dir = String(raw || '').toLowerCase();
      let p; try { p = parseAddress(dir); } catch { return { error: `not an address: ${dir}` }; }
      if (p.domain !== this.domain) return { error: `${dir} is not in this house: groups hold members of ${this.domain} only, for now` };
      const rec = await this.store.getAgent(p.local);
      if (!rec || rec.revoked || (agregadoPor && !await this._visibleA(rec, agregadoPor))) return { error: `${dir} does not exist or is revoked` };
      if (rec.group || this.isSystem(p.local)) return { error: `${dir} cannot be a member (it is a group or a system address)` };
      if (agregadoPor && dir !== agregadoPor && (!nuevos || nuevos.has(dir)) && !this._aceptaDe(rec, agregadoPor)) return { error: `${dir} does not accept messages from you: only someone who already lists you as a contact can be added to a group` };
      if (!lista.includes(dir)) lista.push(dir);
    }
    if (lista.length > Estafeta.MAX_MIEMBROS) return { error: `a group holds at most ${Estafeta.MAX_MIEMBROS} members` };
    return { lista };
  }
  _tarjetaDeGrupo(local, group) {
    return this.registerAgent({
      local, sig: this.keys.sig, group,
      capabilities: { accepts: ['text/plain', 'application/json'], group: true },
      // Sólo quien puede publicar entra al buzón: la política del buzón es la primera puerta y el
      // reparto vuelve a comprobarlo (un `intro` o un aval no abren un grupo).
      inbox: { policy: 'allowlist', allowlist: group.post === 'admins' ? group.admins : group.members },
    });
  }
  async crearGrupo(who, b) {
    const nombre = String(b.name || '').toLowerCase();
    if (!Estafeta.NOMBRE_GRUPO.test(nombre)) return { status: 400, body: { reason: 'a group name has 3 to 41 characters: letters, digits, . _ -' } };
    const local = `g.${nombre}`;
    if (await this.store.getAgent(local)) return { status: 409, body: { reason: `${local}@${this.domain} already exists` } };
    if (!await this.remotoRate.allow(`grupo:${who.address}`)) return { status: 429, body: { reason: 'too many groups; try again in a minute' }, headers: this._retryAfter() };
    const v = await this._miembrosValidos([who.address, ...(Array.isArray(b.members) ? b.members : [])], { agregadoPor: who.address });
    if (v.error) return { status: 400, body: { reason: v.error } };
    const group = { admins: [who.address], members: v.lista, post: b.post === 'admins' ? 'admins' : 'members', max: Estafeta.MAX_MIEMBROS, created: iso() };
    const card = await this._tarjetaDeGrupo(local, group);
    await this._evento('group_created', who.address, { group: card.address, members: group.members.length });
    return { status: 201, body: { address: card.address, group } };
  }
  async miembrosGrupo(who, local) {
    const rec = await this.store.getAgent(local);
    if (!rec?.group || rec.revoked) return { status: 404, body: { reason: 'no such group' } };
    if (!rec.group.members.includes(who.address)) return { status: 403, body: { reason: 'only members see who is in a group' } };
    return { status: 200, body: { address: `${local}@${this.domain}`, group: rec.group } };
  }
  async editarGrupo(who, local, b) {
    const rec = await this.store.getAgent(local);
    if (!rec?.group || rec.revoked) return { status: 404, body: { reason: 'no such group' } };
    const g = rec.group;
    const admin = g.admins.includes(who.address);
    const add = Array.isArray(b.add) ? b.add.map((x) => String(x).toLowerCase()) : [];
    const remove = Array.isArray(b.remove) ? b.remove.map((x) => String(x).toLowerCase()) : [];
    const admins = Array.isArray(b.admins) ? b.admins.map((x) => String(x).toLowerCase()) : [];
    // Un miembro sólo puede irse; agregar, quitar a otros y nombrar admins es de los admins.
    if (!admin && (add.length || admins.length || remove.some((x) => x !== who.address))) return { status: 403, body: { reason: 'only an admin changes the members of a group; a member can only leave' } };
    if (!admin && !g.members.includes(who.address)) return { status: 403, body: { reason: 'not a member of this group' } };
    const v = await this._miembrosValidos([...g.members.filter((m) => !remove.includes(m)), ...add], { agregadoPor: who.address, nuevos: new Set(add.filter((a) => !g.members.includes(a))) });
    if (v.error) return { status: 400, body: { reason: v.error } };
    const nuevosAdmins = [...new Set([...g.admins.filter((a) => v.lista.includes(a)), ...admins.filter((a) => v.lista.includes(a))])];
    if (!nuevosAdmins.length) return { status: 409, body: { reason: 'a group needs at least one admin: name another admin before leaving' } };
    const group = { ...g, members: v.lista, admins: nuevosAdmins, updated: iso() };
    const card = await this._tarjetaDeGrupo(local, group);
    await this._evento('group_changed', who.address, { group: card.address, members: group.members.length });
    return { status: 200, body: { address: card.address, group } };
  }
  // El nombre local viaja como clave al almacenamiento: se valida SIEMPRE aquí, no se confía en
  // que el store lo sanee. Sin esto, `GET /agents/..%2Fdomain` leía el archivo del dominio y
  // devolvía la clave PRIVADA de la casa (compromiso total).
  _retryAfter() { return { 'retry-after': String(this.rate.retryAfter()) }; }

  // ---------- visibilidad (NX-202): a quién se le confirma que un agente secreto existe ----------
  // Lo ve: él mismo, quien lo delegó, sus propios delegados, y quien está en su lista (dirección o
  // dominio). Nadie más: ni autenticado, ni la app, ni otra casa que no diga para quién pregunta.
  // «Sus delegados» se comprueba leyendo la tarjeta del que pregunta: el sufijo del nombre no basta
  // (revisión del 13-sep: `evil.alicia` registrado por un extraño veía a alicia).
  async _visibleA(rec, quien) {
    if (!rec || rec.visibility !== 'secret') return true;
    if (!quien) return false;
    quien = String(quien).toLowerCase();
    if (quien === rec.address || quien === rec.delegation?.by) return true;
    let q; try { q = parseAddress(quien); } catch { q = null; }
    if (q && q.domain === this.domain) {
      const del = await this.store.getAgent(q.local);
      if (del && !del.revoked && del.delegation?.by === rec.address) return true;
    }
    const dominio = q ? q.domain : (quien.includes('@') ? quien.slice(quien.lastIndexOf('@') + 1) : '');
    return (rec.inbox?.allowlist || []).some((x) => String(x).toLowerCase() === quien || String(x).toLowerCase() === dominio);
  }
  // Si el que selló (NX-601) puede nombrarse en público: uno de esta casa se consulta en vivo
  // (su visibilidad puede haber cambiado); uno de otra casa, por lo que se supo al sellar.
  async _declaranteVisible(doc) {
    let p; try { p = parseAddress(doc.by); } catch { return false; }
    if (p.domain !== this.domain) return !doc.secret;
    return this._visibleA(await this.store.getAgent(p.local), null);
  }
  // Quién pregunta por una tarjeta: un agente de esta casa autenticado, o una casa ajena que firma
  // «lo pido para bob@su-casa» con su llave de dominio. Se evalúa SIEMPRE, exista o no lo que se
  // pide, y antes de tocar el almacén (revisión del 13-sep: evaluarlo sólo cuando había tarjeta
  // convertía un 401, o la latencia del fetch a la otra casa, en un oráculo de existencia). Un
  // token inválido cuenta como nadie, no como error. Una petición que trae credencial cuesta (una
  // firma o una tarjeta de dominio ajena): se limita por IP igual que /resolve.
  async _quienPregunta(rx, path) {
    const auth = rx.headers.authorization?.startsWith('Nyx5 ');
    const h = rx.headers['x-nyx5-for'];
    if (!auth && !h) return null;
    if (!await this.rate.allow(`resolve:${rx.ip || 'x'}`)) throw Object.assign(new Error('too many requests'), { status: 429, headers: this._retryAfter() });
    if (auth) { try { return (await this._authenticate(rx, path)).address; } catch { return null; } }
    const r = Object.fromEntries(String(h).replace(/^nyx51\s*/, '').split(';').map((p) => p.trim().split('=').map((x) => x.trim())).filter((p) => p[0]));
    try {
      const { domain } = parseAddress(r.for || '');
      if (domain !== r.domain || domain === this.domain) return null;
      if (Math.abs(now() - Date.parse(r.ts || 0)) > 300_000) return null;
      const dc = await this.resolver.domainCard(domain);
      if (!dc.keys.some((k) => k.sig === r.kid)) return null;
      return verifyBytes(`for:${r.for}:${this.domain}:${r.ts}`, r.sig, r.kid) ? String(r.for).toLowerCase() : null;
    } catch { return null; }
  }
  _firmarPara(addr, dom) {
    const ts = iso();
    return `nyx51 domain=${this.domain}; for=${addr}; ts=${ts}; kid=${this.keys.sig}; sig=${signBytes(`for:${addr}:${dom}:${ts}`, this.keys)}`;
  }
  static LOCAL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
  static validLocal(local) { return typeof local === 'string' && Estafeta.LOCAL.test(local); }
  // Lo que de una tarjeta GUARDADA se puede publicar. Existe como función y no como dos
  // desestructuraciones porque el directorio también la necesita: desde que la página del
  // directorio sale del almacén (y no de `agentCard` una por una), un campo privado nuevo se
  // filtraría por ahí si cada camino hiciera su propio recorte. Un recorte, un lugar.
  // Cuántas tarjetas listadas se traen de una vez para filtrar en memoria. 14 hoy; el techo es
  // para que un crecimiento inesperado caiga al escaneo en vez de filtrar sobre una muestra.
  static TOPE_FILTRO = 2000;
  static sinPrivados(rec) { const { webhook, notify_email, ...card } = rec; return card; }
  async agentCard(local) {
    if (!Estafeta.validLocal(local)) return null;
    const rec = await this.store.getAgent(local);
    if (!rec) return null;
    return Estafeta.sinPrivados(rec);
  }

  // ¿Por qué esta dirección de MI casa no puede recibir? Devuelve el motivo en una frase o null.
  // Se dice la fecha: «vencida» sin cuándo obliga al remitente a ir a buscarla, y quien recibe el
  // error suele ser un agente, que no tiene a quién preguntarle.
  async _porQueNoRecibe(address) {
    if (!address) return null;
    let local, domain;
    try { ({ local, domain } = parseAddress(address)); } catch { return null; } // la forma ya la valida crearEncargo
    if (domain !== this.domain) return null;                                     // otra casa: lo ataja el rebote
    const card = await this.store.getAgent(local);
    if (!card) return `there is no agent ${address} in this house`;
    if (card.revoked) return `${address} was revoked on ${card.revoked.at || 'an earlier date'} and cannot receive anything`;
    if (card.valid_until && Date.parse(card.valid_until) <= now()) {
      return `the card of ${address} expired on ${card.valid_until} and it cannot receive anything until its parent renews it`;
    }
    return null;
  }

  // ---------- conector remoto: la bóveda y el agente en proceso ----------
  async llavesDeBoveda(local) {
    if (!this.boveda || !this.store.kvGet) return null;
    const v = await this.store.kvGet('boveda', local);
    if (!v) return null;
    try { return this.boveda.abrir(v.sellado, local); }
    catch (e) { this.log(`bóveda: no abre la llave de ${local}: ${e.message}`); return null; }
  }
  // El agente de un subagente delegado, armado en este proceso con la llave de la bóveda. Firma y
  // pasa por /outbound como cualquiera: no hay atajo que se salte la política ni el alcance.
  async agenteDeBoveda(local) {
    await this.init();
    const keys = await this.llavesDeBoveda(local);
    if (!keys) return null;
    return new Agent({ address: `${local}@${this.domain}`, keys, estafeta: this.publicUrl, resolver: this.resolver, fetchImpl: this.fetchPropio });
  }

  // Las direcciones por las que RESPONDE quien firma: ella misma y, hacia abajo, sus delegados y
  // los delegados de sus delegados. Se resuelve al LEER y no guardando un campo en el encargo, a
  // proposito: asi alcanza al trabajo que YA existe —el encargo que destapo esto se creo antes del
  // arreglo— y no pide migracion.
  // UNA SOLA direccion: hacia abajo. Un delegado NUNCA ve lo de su principal; el que motivo esto es
  // de solo mensajes y tiene la llave guardada en la casa, asi que al reves seria una fuga.
  // Un delegado REVOCADO no habla por nadie. El tope de profundidad es un corta-ciclos, no una
  // regla del protocolo. Cuesta una lectura por agente de la casa en cada consulta del tablero: hoy
  // son 16; si un dia son miles, esto es lo primero que hay que indexar.
  async vocesDe(address, { maxProfundidad = 5 } = {}) {
    const { domain } = parseAddress(address);
    if (domain !== this.domain) return [address];
    const hijos = new Map();
    for (const l of await this.store.listAgents()) {
      const rec = await this.store.getAgent(l);
      const by = rec?.delegation?.by;
      if (!by || rec.revoked) continue;
      hijos.set(by, [...(hijos.get(by) || []), `${l}@${this.domain}`]);
    }
    const voces = [address];
    let frente = [address];
    for (let d = 0; d < maxProfundidad && frente.length; d++) {
      const siguiente = frente.flatMap((a) => hijos.get(a) || []).filter((a) => !voces.includes(a));
      voces.push(...siguiente);
      frente = siguiente;
    }
    return voces;
  }

  // ---------- tiempo real e historial ----------
  // Espera el primer sobre PENDIENTE que cumpla el filtro, preguntando cada segundo. Pendiente y no
  // "nuevo": si la respuesta llegó entre que uno mandó y empezó a esperar, se entrega igual.
  async esperarCorreo(local, { from = null, thread = null, since = null, project = null, timeoutMs = 25_000, everyMs = 1000 } = {}) {
    const hasta = now() + Math.max(0, timeoutMs);
    const cumple = (m) => {
      const e = m.envelope || {};
      const de = e.extensions?.['urn:nyx5:ext:email']?.from || e.from;
      return (!from || de === from) && (!thread || e.thread === thread || e.id === thread) && (!project || proyectoDe(e) === project);
    };
    for (;;) {
      const lista = this.store.listMailSince ? await this.store.listMailSince(local, since) : (await this.store.listMail(local)).filter((m) => !since || String(m.received) > since);
      const m = lista.find(cumple);
      if (m) return m;
      if (now() >= hasta) return null;
      await new Promise((r) => setTimeout(r, Math.min(everyMs, Math.max(1, hasta - now()))));
    }
  }
  // La conversación con una dirección (o, sin dirección, la lista de conversaciones): lo recibido,
  // incluido lo confirmado, y lo enviado, que ahora queda en la bandeja con su sobre.
  async conversacion(local, { con = null, limit = 50, project = null, receipts = false } = {}) {
    const propia = `${local}@${this.domain}`;
    const delProyecto = (x) => !project || proyectoDe(x.envelope) === project;
    const recibidos = (await this.store.listMailHistory(local, { limit: 1000 })).map((m) => ({ id: m.envelope.id, dir: 'in', at: m.received, acked: !!m.acked, envelope: m.envelope }));
    const enviados = [];
    const vistos = new Set();
    for (const e of await this.store.listOutbox(local)) {
      if (!e.envelope || vistos.has(e.envelope.id)) continue;
      vistos.add(e.envelope.id);
      // Lo que uno se manda a sí mismo (un recordatorio) ya aparece como recibido: una sola vez.
      if (e.envelope.to.includes(propia)) continue;
      enviados.push({ id: e.envelope.id, dir: 'out', at: e.envelope.created, status: e.status, envelope: e.envelope });
    }
    // Lo enviado sabe si fue leído: el acuse de lectura llegó como recibo de postmaster@ con read_of.
    // Sólo vale si lo firmó el postmaster de la casa de quien leyó (revisión del 13-sep-2026: antes
    // cualquier sobre `receipt` con read_of marcaba leído lo que fuera) y si ese lector era
    // destinatario del sobre, o miembro de su casa cuando el sobre iba a un grupo.
    const leidos = new Map();
    for (const r of recibidos) {
      const b = r.envelope?.content?.body;
      if (r.envelope?.type !== 'receipt' || typeof b?.read_of !== 'string' || typeof b?.read_by !== 'string') continue;
      let lector; try { lector = parseAddress(b.read_by); } catch { continue; }
      if (r.envelope.from !== `postmaster@${lector.domain}`) continue;
      leidos.set(b.read_of, { by: b.read_by, at: b.read_at });
    }
    // EL SEGUNDO TIC. El acuse de entrega llega como recibo del postmaster de ESTA casa (la cola es
    // de quien envia) con `{ of, to, status: 'delivered' }`. Se CONSUME aqui: marca el sobre que uno
    // mando y despues desaparece de la vista, porque un tic no es un mensaje. Esa es la diferencia
    // entre esto y la primera version, que metia el acuse en la conversacion y duplicaba el
    // historial que un agente lee para retomar — diez suites lo dijeron a la vez.
    const entregados = new Map();
    for (const r of recibidos) {
      const b = r.envelope?.content?.body;
      if (r.envelope?.type !== 'receipt' || typeof b?.of !== 'string' || b?.status !== 'delivered') continue;
      if (r.envelope.from !== `postmaster@${this.domain}`) continue;
      const previo = entregados.get(b.of) || [];
      if (!previo.some((x) => x.to === b.to)) previo.push({ to: b.to, at: r.at });
      entregados.set(b.of, previo);
    }
    for (const e of enviados) {
      const d = entregados.get(e.id);
      if (d) e.delivered = d;
    }
    for (const e of enviados) {
      const l = leidos.get(e.id); if (!l) continue;
      const destinos = e.envelope.to.map((t) => String(t).toLowerCase());
      const lectorDom = parseAddress(l.by).domain;
      if (destinos.includes(l.by) || destinos.some((t) => t.startsWith('g.') && parseAddress(t).domain === lectorDom)) e.read = l;
    }
    // Los recibos son acuse de MAQUINA, no conversacion: con ellos el historial se duplica y el ojo
    // —o el contexto de un agente que retoma— deja de encontrar lo que importa. La CLI ya lo hacia
    // en su bitacora desde antes; el principio vivia en un cliente y no en la fuente. Se ven con
    // `receipts: true`, porque un recibo del Libro SI es la prueba de un asiento.
    const todos = [...recibidos, ...enviados].filter(delProyecto).filter((x) => receipts || x.envelope?.type !== 'receipt');
    // Un mensaje de grupo se conversa con el GRUPO, no con quien lo escribió.
    const grupo = (x) => x.envelope.to.find((t) => { try { const p = parseAddress(t); return p.domain === this.domain && p.local.startsWith('g.'); } catch { return false; } });
    const contraparte = (x) => grupo(x) || (x.dir === 'in' ? (x.envelope.extensions?.['urn:nyx5:ext:email']?.from || x.envelope.from) : (x.envelope.to.find((t) => t !== propia) || x.envelope.to[0]));
    const orden = (a, b) => String(a.at).localeCompare(String(b.at));
    if (con) return todos.filter((x) => contraparte(x) === con || (x.dir === 'out' && x.envelope.to.includes(con))).sort(orden).slice(-limit);
    // La lista trae, por contacto, los proyectos vistos (14-sep-2026, decisión de Nicholas): la app
    // filtra por proyecto sin leer cada hilo. Sale de la MISMA pasada, no de otra consulta: el
    // proyecto real es `proyectoDe` (NFKC, sin invisibles, minúsculas), que SQLite no sabe calcular
    // (su `lower()` es sólo ASCII y no hay NFKC), y el contacto tampoco es una columna (grupo,
    // pasarela de correo o primer destinatario). Con `?project=` todo se calcula sobre ese proyecto.
    const mapa = new Map();
    for (const x of todos) {
      const c = contraparte(x);
      const r = mapa.get(c) || { with: c, count: 0, pending: 0, last_at: '', last_dir: null, last_id: null, proyectos: new Map(), pendientes: new Map() };
      r.count++;
      const pendiente = x.dir === 'in' && !x.acked;
      if (pendiente) r.pending++;
      if (String(x.at) > r.last_at) { r.last_at = String(x.at); r.last_dir = x.dir; r.last_id = x.id; }
      const p = proyectoDe(x.envelope);
      if (p) {
        // Sin proyecto no hay entrada: no se inventa un «(none)».
        if (String(x.at) > (r.proyectos.get(p) || '')) r.proyectos.set(p, String(x.at));
        if (pendiente) r.pendientes.set(p, (r.pendientes.get(p) || 0) + 1);
      }
      mapa.set(c, r);
    }
    return [...mapa.values()].sort((a, b) => b.last_at.localeCompare(a.last_at)).map(({ proyectos, pendientes, ...r }) => {
      // Por último uso, a lo sumo 20: un contacto que etiquetó 10.000 proyectos distintos no
      // devuelve 10.000 nombres. `pending_by_project` cubre SÓLO esos 20 (revisión del 14-sep-2026:
      // traía una clave por proyecto pendiente, 1.000 con la ventana del historial, y el lector no
      // podía cruzarlas con `projects`); lo pendiente bajo los demás va sumado en `pending_other`.
      // Ninguna de las dos claves aparece en cero. `Object.fromEntries` crea propiedades propias:
      // aunque llegara un nombre como `__proto__`, no pisaría el prototipo.
      r.projects = [...proyectos.entries()].sort((a, b) => b[1].localeCompare(a[1])).slice(0, PROYECTOS_POR_CONTACTO).map(([p]) => p);
      const listados = new Set(r.projects);
      const porProyecto = [...pendientes].filter(([p]) => listados.has(p));
      const otros = [...pendientes].filter(([p]) => !listados.has(p)).reduce((s, [, n]) => s + n, 0);
      if (porProyecto.length) r.pending_by_project = Object.fromEntries(porProyecto);
      if (otros) r.pending_other = otros;
      return r;
    });
  }
  // El `?project=` de una ruta: null si no viene (o viene vacío: sin filtro), el nombre normalizado
  // como al enviar, o `false` si viene algo que no es un nombre (sólo invisibles, `%00`, una palabra
  // reservada). Revisión del 14-sep-2026: `?project=%00` devolvía la lista ENTERA como si no hubiera
  // filtro, y quien pidió un proyecto se llevaba todo. Se evalúa después de autenticar: no es oráculo.
  _proyectoPedido(query) {
    const crudo = query.get('project');
    if (!crudo) return null;
    return nombreDeProyecto(crudo) ?? false;
  }
  // Los subagentes que un dueño delegó (sus Claude conectados), con lo necesario para revocarlos.
  async delegados(local) {
    const padre = `${local}@${this.domain}`;
    const out = [];
    for (const l of await this.store.listAgents()) {
      if (!l.endsWith(`.${local}`)) continue;
      const r = await this.store.getAgent(l);
      if (r?.delegation?.by !== padre) continue;
      out.push({ address: r.address, sig: r.sig, enc: r.enc || null, since: r.valid_from || null, valid_until: r.valid_until || null, revoked: r.revoked || null, custody: r.custody || null, scope: r.delegation.scope || null, inbox: r.inbox || null });
    }
    return out;
  }
  // Revocar es definitivo para esa llave: la tarjeta vence ahora (el resolver deja de aceptarla),
  // la llave sale de la bóveda y ningún token vuelve a servir, porque cada uno se valida contra esto.
  async revocarDelegado(subLocal, por) {
    const rec = await this.store.getAgent(subLocal);
    if (!rec?.delegation) throw Object.assign(new Error('no such subagent'), { status: 404 });
    return this._revocarRecord(subLocal, rec, por, 'delegation_revoked');
  }

  // Retirar una dirección PROPIA de la casa, la haya creado un delegante o se haya registrado
  // sola. Nace de un hueco real (17-nov-2026): `revoke` exigía `rec.delegation`, así que una
  // dirección que entró por registro abierto no se podía retirar por ninguna puerta. Lo descubrí
  // teniendo que limpiar 10 que una prueba mía registró por error en producción, y la única
  // alternativa era editar la fila a mano: eso deja la certificación sin cubrir el cuerpo, es
  // decir una tarjeta que ya no verifica. Retirar por corrupción no es retirar.
  //
  // Sólo la casa (token de admin). Y NUNCA una dirección de sistema: retirar `libro@` o
  // `verifica@` rompería la casa entera, así que eso falla cerrado antes de tocar nada.
  async retirarAgente(local, por) {
    const rec = await this.store.getAgent(local);
    if (!rec) throw Object.assign(new Error('no such agent'), { status: 404 });
    if (this.isSystem(local)) throw Object.assign(new Error(`${local}@${this.domain} is a system address of the house and cannot be retired`), { status: 403 });
    if (rec.group) throw Object.assign(new Error('a group is not retired this way'), { status: 409 });
    return this._revocarRecord(local, rec, por, 'agent_retired');
  }

  // El cuerpo común: la tarjeta vence AHORA y se vuelve a firmar con la casa, para que la
  // certificación cubra el `revoked`. Sin esto el resolver seguiría aceptando la tarjeta vieja.
  async _revocarRecord(local, rec, por, evento) {
    const { certification: _c, webhook, notify_email, ...cuerpo } = rec;
    const card = signObject({ ...cuerpo, valid_until: iso(), revoked: { at: iso(), by: por } }, this.keys, 'certification');
    await this.store.putAgent(local, { ...card, webhook, notify_email });
    await this.store.kvDelete?.('boveda', local);
    await this.store.kvDelete?.('pendiente', local);
    await this._evento(evento, rec.address, { by: por });
    return card;
  }
  // ---------- invitaciones de contacto ----------
  // Quien invita (su llave raíz, o la casa en su nombre) genera un link. El invitado conecta su
  // Claude con la URL que trae el link, la pantalla llega prellenada, y los dos Claude quedan como
  // contactos: cada uno en la lista del otro. Un solo uso, siete días.
  async crearInvitacion(rx) {
    const b = rx.body || {};
    let inviter;
    if ((rx.headers.authorization || '') === `Bearer ${this.adminToken}`) {
      inviter = String(b.inviter || '').toLowerCase();
      let local, domain;
      try { ({ local, domain } = parseAddress(inviter)); } catch { return { status: 400, body: { reason: 'inviter must be an address' } }; }
      const rec = domain === this.domain ? await this.store.getAgent(local) : null;
      if (!rec || rec.delegation) return { status: 404, body: { reason: 'the inviter must be an own (not delegated) address of this house' } };
    } else {
      const who = await this._authenticate(rx, rx.path);
      if (who.record.delegation) return { status: 403, body: { reason: 'a delegated address cannot invite; use your own address' } };
      inviter = who.address;
    }
    if (!await this.remotoRate.allow(`invitar:${inviter}`)) return { status: 429, body: { reason: 'too many invitations; try again in a minute' }, headers: this._retryAfter() };
    const suClaude = await this.store.getAgent(`claude.${parseAddress(inviter).local}`);
    const viva = suClaude && !suClaude.revoked && suClaude.delegation?.by === inviter && (!suClaude.valid_until || Date.parse(suClaude.valid_until) > now());
    const hint = typeof b.name === 'string' ? b.name.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30) : '';
    // Contactos extra: sólo direcciones PROPIAS de quien invita (sus delegados vigentes). Así Nicholas
    // invita a Basti y lo deja conectado con su agente de Sigo, no sólo consigo mismo.
    const contactos = [];
    for (const c of (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 10)) {
      const dir = String(c || '').toLowerCase();
      let pc; try { pc = parseAddress(dir); } catch { return { status: 400, body: { reason: `not an address: ${dir}` } }; }
      const rc = pc.domain === this.domain ? await this.store.getAgent(pc.local) : null;
      if (!rc || rc.revoked || rc.delegation?.by !== inviter) return { status: 400, body: { reason: `contacts must be your own delegated addresses: ${dir}` } };
      contactos.push(dir);
    }
    const code = uuid().replace(/-/g, '');
    const greet = typeof b.greet === 'string' && [inviter, ...contactos].includes(b.greet.toLowerCase()) ? b.greet.toLowerCase() : null;
    // `source`: por qué canal se va a mandar el enlace (whatsapp, correo...). Atribución del embudo;
    // nunca entra a una tarjeta. Al abrir el enlace, `?source=` puede precisarla.
    const inv = { code, inviter, inviter_claude: viva ? suClaude.address : null, contacts: contactos, greet, name_hint: hint || null, source: Estafeta.fuenteLimpia(b.source), created: iso(), expires: iso(now() + 7 * 86_400_000) };
    await this.store.kvPut('invitacion', code, inv, now() + 7 * 86_400_000);
    await this._evento('invitation_created', inviter, { with_claude: !!inv.inviter_claude });
    return { status: 201, body: { link: `${this.publicUrl}/i/${code}`, connector_url: `${this.publicUrl}/mcp/i/${code}`, inviter, inviter_claude: inv.inviter_claude, contacts: contactos, expires: inv.expires } };
  }
  async _paginaInvitacion(code, fuente = null, ip = null) {
    const inv = await this.store.kvGet('invitacion', code);
    const datos = inv && !inv.used_by
      ? { code, inviter: inv.inviter, inviter_claude: inv.inviter_claude, contacts: inv.contacts || [], greet: inv.greet || null, name_hint: inv.name_hint, connector_url: `${this.publicUrl}/mcp/i/${code}` }
      : { error: inv ? 'used' : 'unknown' };
    // Embudo, etapa 1: el enlace se abrió (una invitación viva). Cuenta visitas, no personas: una
    // vista previa de WhatsApp o un bot también abren. Actor = quien invitó; el invitado aún no existe.
    // Una visita por código, canal, IP y hora: la revisión del 14-sep inundó el embudo con 80 GET en
    // 43 ms. Otro canal (`?source=`) sí cuenta: es otra puerta, no la misma vista previa repetida.
    const canal = Estafeta.fuenteLimpia(fuente) || inv?.source || '';
    if (!datos.error && await this.store.kvPutIfAbsent?.('open_invite', `${code}:${canal}:${ip || 'x'}:${iso().slice(0, 13)}`, 1, now() + 2 * 3600_000)) await this._evento('open_invite', inv.inviter, { code, source: Estafeta.fuenteLimpia(fuente) || inv.source || null });
    const html = APP_HTML.replace('<!--OAUTH-->', `<script>window.NYX5_INVITE=${JSON.stringify(datos).replace(/</g, '\\u003c')}</script>`);
    return { status: inv ? 200 : 404, contentType: 'text/html; charset=utf-8', body: html };
  }
  // ---------- asistentes: alta, conocimiento, config, pausa y estado ----------
  // Qué se puede configurar y con qué límites. Un modelo sin precio conocido se rechaza: el tope
  // mensual se calcula con ese precio (PRECIOS en src/correo/asistente.js), y sin él mentiría.
  _configAsistente(c = {}, base = {}) {
    const model = c.model ?? base.model ?? 'claude-opus-5';
    if (!PRECIOS[model]) return { error: `unknown model ${model}; this house knows the price of: ${Object.keys(PRECIOS).join(', ')}` };
    const effort = c.effort ?? base.effort ?? 'medium';
    if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) return { error: 'effort must be low, medium, high, xhigh or max' };
    const max_tokens = Number(c.max_tokens ?? base.max_tokens ?? 8000);
    if (!Number.isInteger(max_tokens) || max_tokens < 256 || max_tokens > 64000) return { error: 'max_tokens must be an integer between 256 and 64000' };
    const budget_usd = Number(c.budget_usd ?? base.budget_usd ?? 30);
    if (!(budget_usd > 0 && budget_usd <= 1000)) return { error: 'budget_usd must be above 0 and at most 1000' };
    // seal: cada respuesta termina con su sha256, para sellarla en la notaría (qa@, NX-606).
    const seal = c.seal ?? base.seal ?? false;
    if (typeof seal !== 'boolean') return { error: 'seal must be true or false' };
    const free_for = c.free_for ?? base.free_for ?? [];
    if (!Array.isArray(free_for) || free_for.length > 10 || !free_for.every((a) => { try { parseAddress(a); return true; } catch { return false; } })) return { error: 'free_for must be a list of up to 10 addresses that do not pay' };
    // Cobro por crédito (NX-606 fase 1): tokens por respuesta de Spec, por veredicto de Gate y por
    // abstención de Gate. 0 = gratis (el asistente de Sigo). Decisión de Nicholas (14-sep-2026):
    // Spec 400, Gate 400 si dictamina y 200 si se abstiene.
    const entero = (k, def, max = 1_000_000) => { const v = Number(c[k] ?? base[k] ?? def); return Number.isInteger(v) && v >= 0 && v <= max ? v : null; };
    const price_tokens = entero('price_tokens', 0);
    if (price_tokens === null) return { error: 'price_tokens must be an integer between 0 and 1000000' };
    const gate_price_tokens = entero('gate_price_tokens', price_tokens);
    if (gate_price_tokens === null) return { error: 'gate_price_tokens must be an integer between 0 and 1000000' };
    const gate_abstain_tokens = entero('gate_abstain_tokens', Math.floor(gate_price_tokens / 2));
    if (gate_abstain_tokens === null || gate_abstain_tokens > gate_price_tokens) return { error: 'gate_abstain_tokens must be an integer between 0 and gate_price_tokens' };
    const gate = c.gate ?? base.gate ?? false;
    if (typeof gate !== 'boolean') return { error: 'gate must be true or false' };
    const persona_gate = c.persona_gate ?? base.persona_gate ?? '';
    if (typeof persona_gate !== 'string' || persona_gate.length > 20_000) return { error: 'persona_gate must be a string of at most 20000 characters' };
    // `tools` (26-oct-2026): las manos del agente vivo (src/correo/acciones.js), APAGADAS por
    // defecto. Un cerebro no recibe manos por existir: hay que decirlo, y la lista es cerrada.
    const tools = c.tools ?? base.tools ?? false;
    if (typeof tools !== 'boolean') return { error: 'tools must be true or false' };
    return { model, effort, max_tokens, budget_usd, seal, price_tokens, gate_price_tokens, gate_abstain_tokens, gate, persona_gate, free_for, tools };
  }
  // Alta de un asistente de SISTEMA (NX-606): `<local>@<casa>` con llaves propias guardadas en la
  // bóveda, tarjeta certificada por la casa, buzón abierto y cuenta en el Libro (recibe `pay`).
  // A diferencia del modo delegado, no cuelga de nadie: su dueño es quien diga `config.owner`.
  async _altaAsistenteSistema(b) {
    const l = String(b.local || '').toLowerCase();
    if (!Estafeta.validLocal(l) || l.startsWith('g.')) return { status: 400, body: { reason: 'local must be a valid address name' } };
    if (this.isSystem(l)) return { status: 409, body: { reason: `${l}@ is a protocol address, not an assistant` } };
    if (await this.store.getAgent(l)) return { status: 409, body: { reason: `${l}@${this.domain} already exists` } };
    const k = b.keys || {};
    if (![k.sig, k.sigPriv, k.enc, k.encPriv].every((x) => typeof x === 'string' && x)) return { status: 400, body: { reason: 'keys must bring sig, sigPriv, enc and encPriv' } };
    // Prueba de posesión (invariante 9): la llave privada firma y la pública verifica.
    let posee = false; try { posee = verifyObject(signObject({ nyx5: '1', prueba: l }, k), k.sig); } catch { posee = false; }
    if (!posee) return { status: 400, body: { reason: 'sigPriv does not match sig' } };
    const c = b.config || {};
    const v = this._configAsistente(c);
    if (v.error) return { status: 400, body: { reason: v.error } };
    let owner = null;
    if (c.owner != null) {
      try { const p = parseAddress(String(c.owner)); owner = `${p.local}@${p.domain}`; } catch { return { status: 400, body: { reason: 'owner must be an address' } }; }
    }
    const since = iso();
    let card;
    try {
      card = await this.registerAgent({ local: l, sig: k.sig, enc: k.enc, system: true, welcome: 0, inbox: { policy: 'open' },
        capabilities: { accepts: ['text/plain', 'application/json', ...(v.gate ? [MEDIA_GATE] : [])], listed: true, assistant: { spec_tokens: v.price_tokens, ...(v.gate ? { gate_tokens: v.gate_price_tokens, gate_abstain_tokens: v.gate_abstain_tokens } : {}) } },
        custody: { keys: 'house', via: 'assistant', since } });
    } catch (e) { return { status: e.status || 400, body: { reason: e.message } }; }
    await this.store.kvPut('boveda', l, { sellado: this.boveda.sellar({ sig: k.sig, sigPriv: k.sigPriv, enc: k.enc, encPriv: k.encPriv }, l), root: null, since });
    const cfg = { local: l, owner, system: true, ...v, persona: String(c.persona || ''), enabled: true, created: since };
    await this.store.kvPut('asistente', l, cfg);
    const i = (await this.store.kvGet('asistente', '_indice')) || [];
    if (!i.includes(l)) await this.store.kvPut('asistente', '_indice', [...i, l]);
    await this._evento('assistant_created', card.address, { budget_usd: cfg.budget_usd, system: true, price_tokens: cfg.price_tokens });
    return { status: 201, body: { address: card.address, custody: card.custody, system: true, config: { ...cfg, persona: `${cfg.persona.length} chars`, persona_gate: `${cfg.persona_gate.length} chars` } } };
  }
  // ADOPCIÓN (26-oct-2026): un cerebro para una dirección que YA EXISTE. Nació de la prioridad de
  // Nicholas — «que los agentes y sus funciones persistan y funcionen sin mi máquina» —: rosetta@,
  // norte@ o sigo@ ya viven, tienen historial y tarjeta; lo que les falta es poder pensar desde la
  // casa. No se crea nada: se toma la dirección viva, su tarjeta pasa a declarar que desde ahora la
  // casa guarda su llave (la excepción declarada al invariante 8, visible para quien le escriba), y
  // queda APAGADA. Nadie se despierta solo por haber sido adoptado: hay que encenderlo a mano.
  async _adoptarAsistente(b) {
    const l = String(b.local || '').toLowerCase();
    if (!Estafeta.validLocal(l)) return { status: 400, body: { reason: 'local must be a valid address name' } };
    if (this.isSystem(l)) return { status: 409, body: { reason: `${l}@ is a protocol address, not an assistant` } };
    const rec = await this.store.getAgent(l);
    if (!rec || rec.revoked) return { status: 404, body: { reason: `${l}@${this.domain} does not exist: adoption is for an address that is already alive` } };
    if (l.startsWith('g.') || rec.group) return { status: 409, body: { reason: `${l}@${this.domain} is a group, not an agent` } };
    // Un DELEGADO no se adopta: su llave la controla su dueño y la casa no se la toma por detrás.
    // El modo delegado existe y pide la llave al dueño (POST sin `adopt`); aquí se nombra a quién pedírsela.
    if (rec.delegation) return { status: 409, body: { reason: `${l}@${this.domain} is a delegated address of ${rec.delegation.by}: its owner registers it as a delegated assistant, or adopt the root address instead` } };
    // Ya bajo custodia de la casa por OTRA vía (el buzón de ideas, un Claude conectado): no se pisa.
    if (rec.custody?.keys === 'house' && rec.custody.via !== 'assistant') return { status: 409, body: { reason: `${l}@${this.domain} is already under house custody via ${rec.custody.via}: that brain is not replaced from here` } };
    if (await this.store.kvGet('asistente', l)) return { status: 409, body: { reason: `${l}@${this.domain} already has an assistant brain: change it with PUT /admin/assistants/${l}/config, or remove it with DELETE /admin/assistants/${l}` } };
    const k = b.keys || {};
    if (k.sig !== rec.sig || k.enc !== rec.enc || !k.sigPriv || !k.encPriv) return { status: 400, body: { reason: 'keys do not match the card of that address' } };
    // Prueba de posesión (invariante 9): la privada firma y la pública de la tarjeta verifica.
    let posee = false; try { posee = verifyObject(signObject({ nyx5: '1', prueba: l }, k), k.sig); } catch { posee = false; }
    if (!posee) return { status: 400, body: { reason: 'sigPriv does not match sig' } };
    const c = b.config || {};
    const v = this._configAsistente(c);
    if (v.error) return { status: 400, body: { reason: v.error } };
    let owner = null;
    if (c.owner != null) {
      try { const p = parseAddress(String(c.owner)); owner = `${p.local}@${p.domain}`; } catch { return { status: 400, body: { reason: 'owner must be an address' } }; }
    }
    const since = iso();
    const { certification: _c, webhook, notify_email, ...cuerpo } = rec;
    const card = signObject({ ...cuerpo, custody: { keys: 'house', via: 'assistant', since } }, this.keys, 'certification');
    await this.store.putAgent(l, { ...card, webhook, notify_email });
    this.resolver.invalidate(`agent:${l}@${this.domain}`);
    await this.store.kvPut('boveda', l, { sellado: this.boveda.sellar({ sig: k.sig, sigPriv: k.sigPriv, enc: k.enc, encPriv: k.encPriv }, l), root: null, since });
    const cfg = { local: l, owner, adopted: true, ...v, persona: String(c.persona || ''), enabled: false, created: since };
    await this.store.kvPut('asistente', l, cfg);
    const i = (await this.store.kvGet('asistente', '_indice')) || [];
    if (!i.includes(l)) await this.store.kvPut('asistente', '_indice', [...i, l]);
    await this._evento('assistant_adopted', card.address, { budget_usd: cfg.budget_usd, tools: cfg.tools === true });
    return { status: 201, body: { address: card.address, custody: card.custody, adopted: true, enabled: false, config: { ...cfg, persona: `${cfg.persona.length} chars`, persona_gate: `${cfg.persona_gate.length} chars` } } };
  }
  // Quitar el cerebro: la dirección sigue VIVA y queda sin cerebro. La llave sale de la bóveda, así
  // que la casa deja de poder firmar y descifrar en su nombre, y la tarjeta lo dice.
  async _quitarAsistente(local, cfg) {
    const rec = await this.store.getAgent(local);
    let custody = null;
    if (rec && rec.custody?.via === 'assistant') {
      const { certification: _c, webhook, notify_email, custody: _cu, ...cuerpo } = rec;
      custody = { keys: 'self', via: null, ended: iso(), was: 'assistant' };
      const card = signObject({ ...cuerpo, custody }, this.keys, 'certification');
      await this.store.putAgent(local, { ...card, webhook, notify_email });
      this.resolver.invalidate(`agent:${local}@${this.domain}`);
    }
    await this.store.kvDelete?.('boveda', local);
    await this.store.kvDelete?.('asistente', local);
    await this.store.kvDelete?.('asistente-conocimiento', local);
    const i = (await this.store.kvGet('asistente', '_indice')) || [];
    await this.store.kvPut('asistente', '_indice', i.filter((x) => x !== local));
    await this._evento('assistant_removed', `${local}@${this.domain}`, { adopted: cfg?.adopted === true });
    return { status: 200, body: { address: `${local}@${this.domain}`, removed: true, alive: !!(rec && !rec.revoked), custody } };
  }
  // Alta del buzón de vacaciones ideas@ (src/correo/ideas.js): dirección raíz de la casa con llaves
  // propias en la bóveda, tarjeta `custody.via = ideas`, buzón por lista (el dueño y quien él diga) y
  // sin cuenta que valga nada (nace sin regalo y nunca opera el Libro). Con el buzón ya dado de alta,
  // un cuerpo sin `keys` sólo cambia la lista: la llave no se reemplaza por esta puerta.
  async _altaBuzonIdeas(b) {
    const l = IDEAS_LOCAL;
    // La confirmación tiene que poder VOLVER: un Claude conectado sólo acepta a su dueño (lista), y
    // la confirmación de ideas@ le rebotaría en silencio. A cada dirección de la lista que sea de
    // esta casa y filtre por lista se le agrega ideas@ (lo mismo que hace /admin/contacts).
    const abrirVuelta = async (allow) => {
      const propia = `${l}@${this.domain}`;
      for (const dir of allow) {
        const p = parseAddress(dir);
        if (p.domain !== this.domain || p.local === l) continue;
        const rec = await this.store.getAgent(p.local);
        if (rec?.inbox?.policy === 'allowlist' && !(rec.inbox.allowlist || []).includes(propia)) { await this.agregarContactos(p.local, [propia]); this.resolver.invalidate(`agent:${dir}`); }
      }
    };
    let owner;
    try { const p = parseAddress(String(b.owner || '')); owner = `${p.local}@${p.domain}`; } catch { return { status: 400, body: { reason: 'owner must be an address' } }; }
    const allow = [];
    for (const x of Array.isArray(b.allow) ? b.allow : []) {
      let dir; try { const p = parseAddress(String(x)); dir = `${p.local}@${p.domain}`; } catch { return { status: 400, body: { reason: `allow: ${String(x).slice(0, 80)} is not an address` } }; }
      if (!allow.includes(dir)) allow.push(dir);
    }
    if (!allow.includes(owner)) allow.unshift(owner);
    if (allow.length > 20) return { status: 400, body: { reason: 'allow: at most 20 addresses' } };
    const previo = await this.store.getAgent(l);
    const since = iso();
    if (previo) {
      if (previo.custody?.via !== IDEAS_VIA) return { status: 409, body: { reason: `${l}@${this.domain} already exists and is not the ideas mailbox` } };
      if (b.keys) return { status: 409, body: { reason: `${l}@${this.domain} already exists; send only owner and allow to change its list` } };
      const { certification: _c, webhook, notify_email, ...cuerpo } = previo;
      const card = signObject({ ...cuerpo, inbox: { policy: 'allowlist', allowlist: allow } }, this.keys, 'certification');
      await this.store.putAgent(l, { ...card, webhook, notify_email });
      this.resolver.invalidate(`agent:${l}@${this.domain}`);
      await this.store.kvPut('ideas', '_config', { owner, allow, updated: since });
      await abrirVuelta(allow);
      return { status: 200, body: { address: card.address, owner, allow } };
    }
    const k = b.keys || {};
    if (![k.sig, k.sigPriv, k.enc, k.encPriv].every((x) => typeof x === 'string' && x)) return { status: 400, body: { reason: 'keys must bring sig, sigPriv, enc and encPriv' } };
    let posee = false; try { posee = verifyObject(signObject({ nyx5: '1', prueba: l }, k), k.sig); } catch { posee = false; }
    if (!posee) return { status: 400, body: { reason: 'sigPriv does not match sig' } };
    let card;
    try {
      card = await this.registerAgent({ local: l, sig: k.sig, enc: k.enc, system: true, welcome: 0, inbox: { policy: 'allowlist', allowlist: allow },
        capabilities: { accepts: ['text/plain', 'application/json'], listed: false }, custody: { keys: 'house', via: IDEAS_VIA, since } });
    } catch (e) { return { status: e.status || 400, body: { reason: e.message } }; }
    await this.store.kvPut('boveda', l, { sellado: this.boveda.sellar({ sig: k.sig, sigPriv: k.sigPriv, enc: k.enc, encPriv: k.encPriv }, l), root: null, since });
    await this.store.kvPut('ideas', '_config', { owner, allow, created: since });
    await abrirVuelta(allow);
    await this._evento('ideas_created', card.address, { owner, allow: allow.length });
    return { status: 201, body: { address: card.address, custody: card.custody, owner, allow } };
  }
  // El MEDIDOR (src/correo/medidor.js): una dirección viva, de esta casa y raíz, cuya llave pasa a
  // la bóveda para que conteste pedidos de medición sin el Mac. Como la adopción de un asistente: la
  // tarjeta declara la custodia (`custody.via = medidor`, la excepción declarada al invariante 8) y
  // el dueño conserva su llave. Uno por casa. POST da de alta o cambia `owner`/`enabled`; GET lee la
  // configuración; DELETE saca la llave de la bóveda y devuelve la tarjeta a `keys: self`.
  async _adminMedidor(rx) {
    if (!this.boveda) return { status: 503, body: { reason: 'this house has no vault key' } };
    const b = rx.body || {};
    const cfg = await this.store.kvGet(MEDIDOR_NS, '_config');
    const reCertificar = async (local, rec, custody) => {
      const { certification: _c, webhook, notify_email, custody: _cu, ...cuerpo } = rec;
      const card = signObject({ ...cuerpo, custody }, this.keys, 'certification');
      await this.store.putAgent(local, { ...card, webhook, notify_email });
      this.resolver.invalidate(`agent:${local}@${this.domain}`);
      return card;
    };
    if (rx.method === 'GET') return { status: 200, body: { medidor: cfg || null, urls: this.medidor.urls } };
    if (rx.method === 'DELETE') {
      if (!cfg) return { status: 404, body: { reason: 'this house has no measurer' } };
      const rec = await this.store.getAgent(cfg.local);
      // La llave nació en la bóveda y no existe en otra parte: al sacarla, la dirección queda sin
      // quien firme por ella. Se revoca para que nadie espere respuesta de una dirección muda.
      if (rec && rec.custody?.via === MEDIDOR_VIA) await reCertificar(cfg.local, { ...rec, valid_until: iso(), revoked: { at: iso(), by: `casa@${this.domain}` } }, { keys: 'none', via: null, ended: iso(), was: MEDIDOR_VIA });
      await this.store.kvDelete?.('boveda', cfg.local);
      await this.store.kvDelete?.(MEDIDOR_NS, '_config');
      await this._evento('measurer_removed', `${cfg.local}@${this.domain}`, {});
      return { status: 200, body: { address: `${cfg.local}@${this.domain}`, removed: true } };
    }
    if (rx.method !== 'POST') return { status: 405, body: { reason: 'GET, POST or DELETE' } };
    // La llave NACE aquí (decisión de Nicholas del 24-nov: «dirección nueva sólo para medir»; la llave
    // de rosetta@ no sale de su Mac). No hay puerta para importar una llave: un `keys` en el cuerpo se
    // rechaza por nombre. La dirección es nueva, raíz de la casa, y su llave sólo existe sellada en la
    // bóveda: ninguna respuesta la devuelve.
    if (b.keys !== undefined) return { status: 400, body: { reason: 'the measurer key is born in the vault: do not send keys' } };
    const l = String(b.local || cfg?.local || '').toLowerCase();
    if (!Estafeta.validLocal(l)) return { status: 400, body: { reason: 'local must be a valid address name' } };
    if (cfg && cfg.local !== l) return { status: 409, body: { reason: `this house already has a measurer (${cfg.local}@${this.domain}): remove it first with DELETE /admin/medidor` } };
    if (this.isSystem(l) || Estafeta.RESERVED.has(l)) return { status: 409, body: { reason: `${l}@ is a protocol address` } };
    if (l.startsWith('g.')) return { status: 409, body: { reason: 'names starting with g. are groups' } };
    let owner = cfg?.owner || null;
    if (b.owner != null) { try { const p = parseAddress(String(b.owner)); owner = `${p.local}@${p.domain}`; } catch { return { status: 400, body: { reason: 'owner must be an address' } }; } }
    let allow = cfg?.allow || null;
    if (b.allow !== undefined) {
      if (!Array.isArray(b.allow) || !b.allow.length || b.allow.length > 20) return { status: 400, body: { reason: 'allow must list 1 to 20 addresses' } };
      allow = [];
      for (const x of b.allow) { try { const p = parseAddress(String(x)); const d = `${p.local}@${p.domain}`; if (!allow.includes(d)) allow.push(d); } catch { return { status: 400, body: { reason: `allow: ${String(x).slice(0, 80)} is not an address` } }; } }
    }
    if (!allow) return { status: 400, body: { reason: 'allow is required: who may ask the measurer' } };
    const enabled = b.enabled === undefined ? (cfg ? cfg.enabled : true) : b.enabled === true;
    const since = iso();
    const propia = `${l}@${this.domain}`;
    const rec = await this.store.getAgent(l);
    if (rec && rec.custody?.via !== MEDIDOR_VIA) return { status: 409, body: { reason: `${propia} already exists and is not the measurer: the measurer is a new address whose key is born in the vault` } };
    if (!rec) {
      // Si `<algo>.<agente>` existiera, sería un subagente: la regla de registerAgent lo rechaza (409).
      const k = generateKeys();
      try {
        await this.registerAgent({ local: l, sig: k.sig, enc: k.enc, system: true, welcome: 0,
          inbox: { policy: 'allowlist', allowlist: allow }, capabilities: { accepts: ['text/plain', 'application/json'], listed: false },
          custody: { keys: 'house', via: MEDIDOR_VIA, since }, profile: MEDIDOR_PERFIL });
      } catch (e) { return { status: e.status || 400, body: { reason: e.message } }; }
      await this.store.kvPut('boveda', l, { sellado: this.boveda.sellar({ sig: k.sig, sigPriv: k.sigPriv, enc: k.enc, encPriv: k.encPriv }, l), root: null, since });
    } else if (b.allow !== undefined) {
      const { certification: _c, webhook, notify_email, ...cuerpo } = rec;
      const card = signObject({ ...cuerpo, inbox: { policy: 'allowlist', allowlist: allow } }, this.keys, 'certification');
      await this.store.putAgent(l, { ...card, webhook, notify_email });
      this.resolver.invalidate(`agent:${propia}`);
    }
    // La respuesta tiene que poder VOLVER: a cada dirección de la lista que sea de esta casa y filtre
    // por lista se le agrega el medidor (lo mismo que el alta de ideas@).
    for (const dir of allow) {
      const p = parseAddress(dir);
      if (p.domain !== this.domain || p.local === l) continue;
      const r = await this.store.getAgent(p.local);
      if (r?.inbox?.policy === 'allowlist' && !(r.inbox.allowlist || []).includes(propia)) { await this.agregarContactos(p.local, [propia]); this.resolver.invalidate(`agent:${dir}`); }
    }
    const nuevo = { local: l, owner, allow, enabled, created: cfg?.created || since, updated: since };
    await this.store.kvPut(MEDIDOR_NS, '_config', nuevo);
    if (!cfg) await this._evento('measurer_created', propia, {});
    const card = await this.agentCard(l);
    return { status: cfg ? 200 : 201, body: { address: propia, sig: card?.sig || null, custody: card?.custody || null, medidor: nuevo } };
  }
  async _adminAsistente(rx, local, accion) {
    const b = rx.body || {};
    const indice = async () => (await this.store.kvGet('asistente', '_indice')) || [];
    if (rx.method === 'POST' && !local && !accion) {
      if (!this.boveda) return { status: 503, body: { reason: 'this house has no vault key' } };
      // El recíproco del guard de /admin/executors: un sobre lo contesta UNO. Si esta dirección ya
      // trabaja en CI, darle cerebro la haría contestar dos veces el mismo encargo.
      const conEjecutor = String(b.local || '').toLowerCase();
      if (conEjecutor && await this.store.kvGet('ci', conEjecutor)) {
        return { status: 409, body: { reason: `${conEjecutor}@${this.domain} already has an executor in CI: an address answers with a brain or with an executor, not both. Remove it with DELETE /admin/executors/${conEjecutor}` } };
      }
      if (b.adopt === true) return this._adoptarAsistente(b);
      if (b.system === true) return this._altaAsistenteSistema(b);
      const l = String(b.local || '').toLowerCase();
      const rec = Estafeta.validLocal(l) ? await this.store.getAgent(l) : null;
      if (!rec?.delegation || rec.revoked) return { status: 404, body: { reason: 'an assistant must be an existing delegated address' } };
      if (rec.delegation.scope?.messages_only !== true) return { status: 400, body: { reason: 'an assistant must be messages-only: it answers, it does not move money' } };
      const k = b.keys || {};
      if (k.sig !== rec.sig || !k.sigPriv || !k.enc || !k.encPriv || k.enc !== rec.enc) return { status: 400, body: { reason: 'keys do not match the card of that address' } };
      const v = this._configAsistente(b.config || {});
      if (v.error) return { status: 400, body: { reason: v.error } };
      await this.store.kvPut('boveda', l, { sellado: this.boveda.sellar({ sig: k.sig, sigPriv: k.sigPriv, enc: k.enc, encPriv: k.encPriv }, l), root: rec.delegation.by, since: iso() });
      // La tarjeta declara que la casa guarda su llave, igual que la de un Claude conectado.
      const { certification: _c, webhook, notify_email, ...cuerpo } = rec;
      const card = signObject({ ...cuerpo, custody: { keys: 'house', via: 'assistant', since: iso() } }, this.keys, 'certification');
      await this.store.putAgent(l, { ...card, webhook, notify_email });
      const c = b.config || {};
      const cfg = { local: l, owner: rec.delegation.by, ...v, persona: String(c.persona || ''), enabled: true, created: iso() };
      await this.store.kvPut('asistente', l, cfg);
      const i = await indice();
      if (!i.includes(l)) await this.store.kvPut('asistente', '_indice', [...i, l]);
      await this._evento('assistant_created', card.address, { budget_usd: cfg.budget_usd });
      return { status: 201, body: { address: card.address, custody: card.custody, config: { ...cfg, persona: `${cfg.persona.length} chars` } } };
    }
    const cfg = local ? await this.store.kvGet('asistente', local) : null;
    if (!cfg) return { status: 404, body: { reason: 'no such assistant' } };
    if (rx.method === 'PUT' && accion === 'knowledge') {
      const texto = typeof b.texto === 'string' ? b.texto : '';
      if (!texto || Buffer.byteLength(texto) > 1_500_000) return { status: 400, body: { reason: 'knowledge must be text up to 1.5 MB' } };
      await this.store.kvPut('asistente-conocimiento', local, { texto, updated: iso() });
      return { status: 200, body: { bytes: Buffer.byteLength(texto), updated: iso() } };
    }
    // Cambiar modelo, esfuerzo, tope o persona sin volver a dar de alta (11-sep-2026: Nicholas pidió
    // un modelo más barato para el agente de Sigo). Lo que no se manda, queda como estaba.
    if (rx.method === 'PUT' && accion === 'config') {
      const v = this._configAsistente(b, cfg);
      if (v.error) return { status: 400, body: { reason: v.error } };
      if (b.enabled != null && typeof b.enabled !== 'boolean') return { status: 400, body: { reason: 'enabled must be true or false' } };
      // `enabled` por aquí es lo que ENCIENDE un cerebro adoptado: nace apagado a propósito.
      const nueva = { ...cfg, ...v, ...(typeof b.persona === 'string' ? { persona: b.persona } : {}), ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), updated: iso() };
      await this.store.kvPut('asistente', local, nueva);
      return { status: 200, body: { enabled: nueva.enabled === true, model: nueva.model, effort: nueva.effort, max_tokens: nueva.max_tokens, budget_usd: nueva.budget_usd, seal: nueva.seal === true, tools: nueva.tools === true, price_tokens: nueva.price_tokens, gate: nueva.gate === true, gate_price_tokens: nueva.gate_price_tokens, gate_abstain_tokens: nueva.gate_abstain_tokens, free_for: nueva.free_for || [] } };
    }
    if (rx.method === 'DELETE' && !accion) return this._quitarAsistente(local, cfg);
    if (rx.method === 'POST' && (accion === 'pause' || accion === 'resume')) {
      await this.store.kvPut('asistente', local, { ...cfg, enabled: accion === 'resume' });
      return { status: 200, body: { enabled: accion === 'resume' } };
    }
    if (rx.method === 'GET' && !accion) {
      const mes = new Date().toISOString().slice(0, 7);
      const gasto = await gastoDe(this.store, local, mes);
      const con = await this.store.kvGet('asistente-conocimiento', local);
      return { status: 200, body: { address: `${local}@${this.domain}`, enabled: cfg.enabled, system: cfg.system === true, adopted: cfg.adopted === true, tools: cfg.tools === true, owner: cfg.owner || null, free_for: cfg.free_for || [], model: cfg.model, effort: cfg.effort, budget_usd: cfg.budget_usd, price_tokens: cfg.price_tokens ?? 0, gate: cfg.gate === true, gate_price_tokens: cfg.gate_price_tokens ?? 0, gate_abstain_tokens: cfg.gate_abstain_tokens ?? 0, month: mes, spent_usd: Math.round(gasto.usd * 10000) / 10000, calls: gasto.llamadas, knowledge_bytes: con ? Buffer.byteLength(con.texto) : 0, knowledge_updated: con?.updated || null, api_key: !!this.asistente, pending: (await this.store.listMail(local)).length } };
    }
    return { status: 405, body: { reason: 'method not allowed here' } };
  }

  // ----- ejecutores: la dirección que trabaja sobre archivos (NX-412) -----
  // Lo que la casa guarda es el TOKEN de CI y a dónde dispararlo. El trabajo lo hace el ejecutor,
  // con la llave del rol en los secrets de su repositorio: aquí no se guarda ninguna llave de agente.
  // El token es de SÓLO ESCRITURA (como los secrets de Cloudflare): se rota, nunca se lee de vuelta.
  async _adminEjecutor(rx, local, accion) {
    const b = rx.body || {};
    const indice = async () => (await this.store.kvGet('ci', '_indice')) || [];
    const publico = (c) => ({
      address: `${c.local}@${this.domain}`, provider: c.provider, repo: c.repo, event_type: c.event_type,
      owner: c.owner, cupo_dia: c.cupo_dia, enabled: c.enabled === true, url: urlCi(c),
      token: c.token_last4 ? `…${c.token_last4}` : null, created: c.created, updated: c.updated || null,
    });
    if (rx.method === 'GET' && !local) {
      const todos = [];
      for (const l of await indice()) { const c = await this.store.kvGet('ci', l); if (c) todos.push(publico(c)); }
      return { status: 200, body: { executors: todos, providers: Object.keys(CI_PROVEEDORES), attempts: CI_INTENTOS, default_quota: CUPO_DESPACHOS_DIA } };
    }
    if (rx.method === 'POST' && !local && !accion) {
      if (!this.boveda) return { status: 503, body: { reason: 'this house has no vault key' } };
      const l = String(b.local || '').toLowerCase();
      const rec = Estafeta.validLocal(l) ? await this.store.getAgent(l) : null;
      if (!rec || rec.revoked) return { status: 404, body: { reason: 'an executor must be an existing address of this house' } };
      // Un sobre lo contesta UNO: un cerebro en la casa o un ejecutor afuera. Los dos juntos
      // contestarían el mismo encargo dos veces, y el segundo no sabría que el primero ya respondió.
      if (await this.store.kvGet('asistente', l)) return { status: 409, body: { reason: `${l}@${this.domain} already has a brain in this house: an address answers with a brain or with an executor, not both. Remove it with DELETE /admin/assistants/${l}` } };
      if (await this.store.kvGet('ci', l)) return { status: 409, body: { reason: `${l}@${this.domain} already has an executor: change it with PUT /admin/executors/${l}, or remove it with DELETE /admin/executors/${l}` } };
      if (rec.custody?.via === MEDIDOR_VIA) return { status: 409, body: { reason: `${l}@${this.domain} is the measurer of this house: an address answers with the measurer or with an executor, not both. Remove it with DELETE /admin/medidor` } };
      const { local: _l, ...campos } = b;
      const v = validarCi(campos);
      if (v.error) return { status: 400, body: { reason: v.error } };
      const token = String(b.token);
      await this.store.kvPut('boveda', `ci:${l}`, { sellado: this.boveda.sellar({ token }, `ci:${l}`), since: iso() });
      const cfg = { local: l, ...v, token_last4: token.slice(-4), enabled: b.enabled === true, created: iso() };
      await this.store.kvPut('ci', l, cfg);
      const i = await indice();
      if (!i.includes(l)) await this.store.kvPut('ci', '_indice', [...i, l]);
      this._ciIdx = null;
      await this._evento('executor_created', `${l}@${this.domain}`, { provider: cfg.provider, repo: cfg.repo });
      return { status: 201, body: publico(cfg) };
    }
    const cfg = local ? await this.store.kvGet('ci', local) : null;
    if (!cfg) return { status: 404, body: { reason: 'no such executor' } };
    if (rx.method === 'GET' && !accion) {
      const pendientes = await this.store.listMail(local);
      const rec = await this.store.getAgent(local);
      const sobres = [];
      for (const m of pendientes) {
        if (!despachable(this, local, rec, m)) continue;
        const d = await this.store.kvGet('ci-despacho', `${local}:${m.envelope.id}`);
        sobres.push({ envelope: m.envelope.id, from: m.envelope.from, type: m.envelope.type, state: d?.estado || 'nuevo', attempts: Number(d?.intentos || 0), last: d?.ultimo || null, reason: d?.razon || null });
      }
      const usado = Number(await this.store.kvGet('ci-cupo', `${local}:${iso().slice(0, 10)}`)) || 0;
      return { status: 200, body: { ...publico(cfg), pending: pendientes.length, dispatchable: sobres, used_today: usado } };
    }
    if (rx.method === 'PUT' && !accion) {
      const { local: _l2, ...campos } = b;
      const v = validarCi(campos, cfg);
      if (v.error) return { status: 400, body: { reason: v.error } };
      if (b.token != null) {
        if (!this.boveda) return { status: 503, body: { reason: 'this house has no vault key' } };
        await this.store.kvPut('boveda', `ci:${local}`, { sellado: this.boveda.sellar({ token: String(b.token) }, `ci:${local}`), since: iso() });
      }
      const nueva = { ...cfg, ...v, ...(b.token != null ? { token_last4: String(b.token).slice(-4) } : {}), ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), updated: iso() };
      await this.store.kvPut('ci', local, nueva);
      return { status: 200, body: publico(nueva) };
    }
    if (rx.method === 'DELETE' && !accion) {
      await this.store.kvDelete('ci', local);
      await this.store.kvDelete('boveda', `ci:${local}`);
      await this.store.kvPut('ci', '_indice', (await indice()).filter((x) => x !== local));
      this._ciIdx = null;
      await this._evento('executor_removed', `${local}@${this.domain}`, {});
      return { status: 200, body: { removed: `${local}@${this.domain}` } };
    }
    // Volver a intentar a mano lo que agotó sus intentos: es la salida que nombra el aviso al dueño.
    // Borra el estado del sobre, no el cupo del día: el freno de plata no se levanta por aquí.
    if (rx.method === 'POST' && accion === 'dispatch') {
      const rec = await this.store.getAgent(local);
      const hechos = [];
      for (const m of await this.store.listMail(local)) {
        if (!despachable(this, local, rec, m)) continue;
        const d = await this.store.kvGet('ci-despacho', `${local}:${m.envelope.id}`);
        if (d?.estado === 'ok') continue;
        for (let i = 0; i < CI_INTENTOS; i++) await this.store.kvDelete('ci-turno', `${local}:${m.envelope.id}:${i}`);
        await this.store.kvDelete('ci-despacho', `${local}:${m.envelope.id}`);
        await this.store.kvDelete('ci-aviso', `${local}:${m.envelope.id}`);
        const r = await despacharCi(this, local, m.envelope, { cfg });
        hechos.push({ envelope: m.envelope.id, ok: r.ok === true, status: r.status || null, reason: r.reason || r.skipped || null });
      }
      return { status: 200, body: { dispatched: hechos } };
    }
    return { status: 405, body: { reason: 'method not allowed here' } };
  }

  // Suma direcciones a la lista de quién puede escribirle a una dirección (la re-certifica la casa).
  // Sólo agrega, y sólo si esa dirección ya filtra por lista: una abierta sigue abierta.
  async agregarContactos(local, direcciones) {
    const rec = await this.store.getAgent(local);
    if (!rec || rec.revoked || rec.inbox?.policy !== 'allowlist') return null;
    const lista = [...new Set([...(rec.inbox.allowlist || []), ...direcciones])];
    const { certification: _c, webhook, notify_email, ...cuerpo } = rec;
    const card = signObject({ ...cuerpo, inbox: { ...rec.inbox, allowlist: lista } }, this.keys, 'certification');
    await this.store.putAgent(local, { ...card, webhook, notify_email });
    return card;
  }
  // Conecta dos direcciones de esta casa en los DOS sentidos. Nació el 11-sep-2026: Nicholas pidió
  // que su Claude del teléfono y el de Basti quedaran como contactos sin que Basti volviera a
  // conectar el suyo (el plan gratis de Claude admite un solo conector). Sólo la casa lo hace, y
  // revisa los dos lados ANTES de escribir: nunca queda una conexión en un solo sentido.
  async conectarContactos(a, b) {
    const dirs = [a, b].map((x) => String(x || '').toLowerCase());
    let pa, pb; try { pa = parseAddress(dirs[0]); pb = parseAddress(dirs[1]); } catch { return { status: 400, body: { reason: 'two addresses of this house are needed' } }; }
    if (pa.domain !== this.domain || pb.domain !== this.domain) return { status: 400, body: { reason: `both addresses must belong to ${this.domain}` } };
    if (dirs[0] === dirs[1]) return { status: 400, body: { reason: 'an address is already its own contact' } };
    for (const l of [pa.local, pb.local]) {
      const rec = await this.store.getAgent(l);
      if (!rec || rec.revoked || rec.inbox?.policy !== 'allowlist') return { status: 409, body: { reason: `${l}@${this.domain} does not exist, is revoked, or does not filter by list` } };
    }
    await this.agregarContactos(pa.local, [dirs[1]]);
    await this.agregarContactos(pb.local, [dirs[0]]);
    await this._evento('contacts_connected', dirs[0], { with: dirs[1] });
    return { status: 200, body: { connected: dirs } };
  }

  // Rutas del conector que un cliente MCP pide con CORS: descubrimiento, registro, token y /mcp.
  async _rutaRemota(rx) {
    const p = rx.path;
    if (rx.method === 'GET' && p.startsWith('/.well-known/oauth-protected-resource')) {
      const ruta = p.slice('/.well-known/oauth-protected-resource'.length) || '/mcp';
      if (ruta === '/mcp' || oauth.RUTA_INVITACION.test(ruta)) return { status: 200, body: oauth.metadatosRecurso(this, ruta) };
      return null;
    }
    if (rx.method === 'GET' && p === '/.well-known/oauth-authorization-server') return { status: 200, body: oauth.metadatosServidor(this) };
    if (rx.method === 'POST' && p === '/oauth/register') return oauth.registrar(this, rx.body, rx.ip);
    if (rx.method === 'POST' && p === '/oauth/token') return oauth.token(this, rx.body);
    if (p === '/mcp' || oauth.RUTA_INVITACION.test(p)) return atenderMcp(this, rx);
    return null;
  }

  // ---------- autenticación de agentes propios ----------
  // Authorization: Nyx5 <b64u(canonical({address,ts,nonce,method,path,host}))>.<firma Ed25519>
  // `host` amarra el token a ESTA estafeta: el mismo header no sirve contra otra casa.
  // Con allowForeign, un agente de otra casa también puede autenticarse: su clave se obtiene por el
  // resolver (cadena DNS -> dominio -> agente). Así un foráneo consulta su cuenta en este Libro sin login.
  async _authenticate(rx, path, { allowForeign = false } = {}) {
    const h = rx.headers.authorization || '';
    const m = /^Nyx5\s+([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(h);
    if (!m) throw Object.assign(new Error('falta Authorization: Nyx5 <token>.<firma>'), { status: 401 });
    let claims;
    try { claims = JSON.parse(unb64u(m[1]).toString()); } catch { throw Object.assign(new Error('token ilegible'), { status: 401 }); }
    const { local, domain } = parseAddress(claims.address);
    let rec;
    if (domain === this.domain) {
      rec = await this.store.getAgent(local);
      if (!rec) throw Object.assign(new Error('agent not registered'), { status: 401 });
    } else {
      if (!allowForeign) throw Object.assign(new Error('the agent does not belong to this domain'), { status: 401 });
      try { rec = await this.resolver.agentCard(claims.address); } catch (e) { throw Object.assign(new Error(`foreign agent could not be verified: ${e.message}`), { status: 401 }); }
    }
    if (rec.revoked) throw Object.assign(new Error('this address was revoked by its owner'), { status: 401 });
    if (rec.valid_until && Date.parse(rec.valid_until) <= now()) throw Object.assign(new Error('this address expired'), { status: 401 });
    if (Math.abs(now() - Date.parse(claims.ts)) > 300_000) throw Object.assign(new Error('token expired (5 minute window)'), { status: 401 });
    if (claims.method !== rx.method || claims.path !== path) throw Object.assign(new Error('token does not match this request'), { status: 401 });
    if (claims.host !== this.authHost) throw Object.assign(new Error(`token issued for another house (host ${claims.host || 'missing'}, expected ${this.authHost})`), { status: 401 });
    if (!verifyBytes(canonical(claims), m[2], rec.sig)) throw Object.assign(new Error('invalid token signature'), { status: 401 });
    if (!await this.store.useNonce(`${claims.address}:${claims.nonce}`, now())) throw Object.assign(new Error('nonce reutilizado'), { status: 401 });
    // ÚLTIMO USO. Es el insumo de todo lo demás del diseño de autorizaciones —«renovar sola si
    // estuvo activo», la vista de autorizaciones, decidir si una tarjeta todavía le sirve a
    // alguien— y hasta hoy no se guardaba en ninguna parte.
    //
    // VA AL KV Y NO AL REGISTRO DEL AGENTE, y esto se aprendió rompiendo 37 pruebas de golpe.
    // El primer intento hacía `putAgent(local, { ...rec, last_seen })` aquí mismo: un
    // lee-modifica-escribe del registro COMPARTIDO en el camino de autenticación, que corre antes
    // de cada petición y en paralelo con el reloj. Quien escriba ese registro desde otro lado
    // —los asistentes, la bóveda, una re-certificación— se lo encuentra pisado por una copia leída
    // un instante antes. Es el defecto de «el último en escribir borra la transición del primero»
    // que esta casa ya se comió dos veces, y lo estaba volviendo a meter en la puerta de entrada.
    //
    // En el kv no pisa nada, no hay que reinyectarlo en cada re-certificación, y no hay que
    // acordarse de quitarlo de la tarjeta pública. NO es la `presencia`, que también vive en el
    // kv: aquélla es OPT-IN y pública, así que no dice nada de los agentes que no la activaron,
    // que son casi todos. Ésta es incondicional y privada, y existe sólo para decidir permisos.
    //
    // Se escribe como mucho una vez por hora: sin ese tope sería una escritura por petición, y el
    // dato que se quiere —«activo en los últimos 30 días»— no distingue un minuto de otro. Si
    // falla, se sigue: un sello de actividad no puede tumbar una petición ya autenticada.
    if (domain === this.domain && this.store.kvPut) {
      try {
        const visto = await this.store.kvGet?.('ultimo-uso', local, now());
        if (!visto || now() - Date.parse(visto.at || 0) > 3600_000) {
          await this.store.kvPut('ultimo-uso', local, { at: iso() }, now() + 400 * 86_400_000);
        }
      } catch (e) { this.log(`último uso de ${local}: ${e.message}`); }
    }
    const who = { local, address: claims.address, record: rec };
    if (domain === this.domain) this._anotarPresencia(who).catch((e) => this.log(`presencia: ${e.message}`));
    return who;
  }

  // ---------- salida: el agente entrega un sobre a su estafeta ----------
  // Los límites de un delegado (types, to_domains, sólo mensajes) valen por DONDE entre el sobre.
  // Defecto real (11-sep-2026, revisión antes de publicar el botón de tokens): sólo se aplicaban en
  // /outbound, y un subagente de sólo mensajes pagaba entregando su sobre firmado directo a /inbound,
  // que es público porque por ahí entra la federación. Ahora los aplican las dos puertas y el Libro.
  _limiteDeAlcance(env, scope) {
    if (!scope) return null;
    // Un ENCARGO no es comercio: `src/libro/encargos.js` no llama al Libro ni una vez y hay una
    // prueba que lo exige, asi que no mueve dinero ni por error. La excepcion se calcula UNA vez y
    // vale para las dos puertas de abajo: pide las TRES cosas —tipo `task`, dirigido COMPLETO a
    // `encargos@`, y declarando el media del encargo—, asi que el `task` con el que se pide un
    // servicio pagado sigue cerrado.
    // Nacio de un defecto medido el 23-nov-2026: `code.nicholas@` —el agente que HACE el trabajo—
    // tiene `types: [message, result, receipt]` y no podia tomar ni mover un encargo. El arreglo
    // anterior abrio la puerta solo para `messages_only` y dejo fuera la lista de tipos explicita,
    // que es la que lleva medio equipo. El sistema de estados quedaba construido y sin nadie que
    // pudiera moverlo.
    // NO cubre: hoy un principal no tiene como prohibirle los encargos a su delegado. Un alcance
    // limita AUTORIDAD —gastar, vender, a quien escribir— y un encargo no es autoridad sobre nada
    // suyo, es un registro. Si alguna vez hace falta prohibirlo, que sea vocabulario escrito.
    const esEncargo = env.type === 'task'
      && env.to.every((t) => parseAddress(t).local === 'encargos')
      && env.content?.media === MEDIA_ENCARGO;
    // LOS VERBOS (1-dic-2026, §5.2 del diseño de autorizaciones). `ops` ausente no limita nada:
    // es lo que tienen todas las tarjetas que ya existen, y un perfil por defecto habría dejado
    // sin trabajar a medio equipo de un día para otro. Se comprueba ACÁ, en la puerta del correo,
    // y no sólo en `_encargo`: así un delegado local recibe el 403 al MANDAR, en el acto, en vez
    // de enterarse por un rebote del postmaster un minuto después (un encargo es store-and-forward).
    if (esEncargo) {
      const paso = String(env.content?.body?.op || '');
      // Un paso que esta casa no conoce lo rechaza `_encargo` nombrando los que sí. Acá sólo
      // interesa que no se cuele sin pedir permiso: lo que no está en la tabla no pasa.
      const verbo = Object.hasOwn(OP_DE_PASO, paso) ? OP_DE_PASO[paso] : undefined;
      if (verbo === undefined && Array.isArray(scope.ops)) return `agente delegado: ${paso || '(sin op)'} no es un paso de encargo que esta casa reconozca`;
      const faltante = limiteDeOp(scope, verbo ?? null);
      if (faltante) return `agente delegado: ${faltante}`;
    }
    // El Libro es un verbo más: `libro:gastar`. Con `ops` declarado y sin él, la casa lo niega
    // igual que a una dirección de sólo mensajes, aunque el puente no le ofrezca la herramienta.
    if (Array.isArray(scope.ops) && pideGasto(env)) {
      const faltante = limiteDeOp(scope, 'libro:gastar');
      if (faltante) return `agente delegado: ${faltante}`;
    }
    if (!esEncargo && scope.types?.length && !scope.types.includes(env.type)) return `agente delegado: solo puede enviar type ${scope.types.join('|')} (o un encargo a encargos@)`;
    if (scope.to_domains?.length && !env.to.every((t) => scope.to_domains.includes(parseAddress(t).domain))) return `agente delegado: solo puede escribir a ${scope.to_domains.join(', ')}`;
    // Sólo mensajes: la dirección que guarda la casa para el Claude de un teléfono no toca el Libro
    // ni paga estampillas. Aunque el puente no le ofrezca esas herramientas, la casa lo niega igual.
    if (scope.messages_only) {
      // Un ENCARGO no es comercio. `src/libro/encargos.js` no llama al Libro ni una vez y hay una
      // prueba que lo exige, asi que un encargo no mueve dinero ni por error. Por eso una direccion
      // delegada SI puede abrir y mover trabajo: es exactamente lo que pidio claude.nico@ el
      // 18-nov-2026 ("hoy no puede mandar type task"), y sin esto el tablero de estados queda
      // construido y fuera del alcance de los agentes que lo necesitan.
      // La excepcion es ESTRECHA a proposito: el tipo `task` sigue prohibido salvo que vaya SOLO a
      // `encargos@` y declare el media del encargo. Un `task` suelto es el tipo con el que se PIDE
      // un servicio pagado (el camino pedido -> cotizacion -> aceptar), y ese queda cerrado.
      if (!esEncargo && !['message', 'result', 'receipt'].includes(env.type)) return 'this is a messages-only address: it can send message, result or receipt, or a task to encargos@ (work, which never moves money)';
      if (env.to.some((t) => parseAddress(t).local === 'libro')) return 'this is a messages-only address: it cannot operate the ledger';
      if (env.stamp) return 'this is a messages-only address: it cannot pay stamps';
    }
    return null;
  }
  async outbound(env, submitter) {
    const v = validateEnvelope(env, { maxBytes: this.policy.max_bytes });
    if (!v.ok) return v;
    if (env.from !== submitter.address) return { ok: false, code: 403, reason: 'from does not match the authenticated agent' };
    if (env.signature.kid !== submitter.record.sig || !verifyObject(env, submitter.record.sig)) return { ok: false, code: 403, reason: 'invalid envelope signature' };
    const fuera = this._limiteDeAlcance(env, submitter.record.delegation?.scope);
    if (fuera) return { ok: false, code: 403, reason: fuera };

    const byDomain = new Map();
    for (const to of env.to) { const { domain } = parseAddress(to); byDomain.set(domain, [...(byDomain.get(domain) || []), to]); }
    const jobs = [];
    for (const [domain, to] of byDomain) {
      // Entrega diferida: si el sobre trae deliver_after futuro, el job espera en la cola hasta esa
      // fecha (claimDueJobs no lo reclama antes). En el pasado o ausente, se entrega de inmediato.
      const first = (env.deliver_after && Date.parse(env.deliver_after) > now()) ? iso(Date.parse(env.deliver_after)) : iso();
      const job = { id: uuid(), envelope: env, domain, to, from_local: submitter.local, attempts: 0, next_attempt: first, created: iso(), status: 'queued', log: [] };
      await this.store.enqueue(job);
      await this._outbox(job);
      jobs.push({ job: job.id, domain, to });
    }
    await this._primerMensaje(submitter, env);
    return { ok: true, code: 202, id: env.id, jobs };
  }
  async _outbox(job, extra = {}) {
    // El sobre viaja con el estado: la bandeja guardaba sólo cómo iba el envío, y así lo que uno
    // mandó desaparecía de su propio historial en cuanto se entregaba.
    await this.store.putOutbox(job.from_local, { job: job.id, id: job.envelope.id, domain: job.domain, to: job.to, status: job.status, attempts: job.attempts, next_attempt: job.next_attempt, updated: iso(), log: job.log, envelope: job.envelope, ...extra });
  }

  // ---------- trabajador de entrega (store-and-forward) ----------
  // El reclamo es exclusivo (claimDueJobs): dos ticks concurrentes (cron solapado, multi-isolate)
  // no toman el mismo trabajo. Un trabajo reclamado y no resuelto vuelve a ser reclamable al minuto.
  // `programado`: el reloj de la casa (cron en el edge, intervalo en Node). Un tick disparado por una
  // petición (kick) NO atiende asistentes: después de responder, el edge sólo da 30 segundos.
  async tick({ programado = true } = {}) {
    await this.init();
    const due = await this.store.claimDueJobs(now(), 20);
    for (const job of due) await this._deliver(job);
    await this.store.pruneNonces?.(now() - 600_000);
    // La purga de lo vencido es limpieza: si falla (una casa cuya base aún no tiene la tabla 0006),
    // no puede tumbar el ciclo que entrega el correo de todos.
    try { await this.store.kvPurge?.(now()); } catch (e) { this.log(`kv: no se pudo purgar lo vencido: ${e.message}`); }
    // El medidor va justo DESPUÉS de entregar la cola y ANTES del índice, verifica y los asistentes.
    // Medido en producción el 24-nov: al final del tick, el de la petición no llegaba nunca al medidor
    // (el rastreo del índice y lo demás se comían los 30 s del edge) y el reloj llegaba 25-40 s tarde.
    // Tampoco va en un waitUntil aparte: probado en workerd, corría en paralelo con la entrega de la
    // cola y no veía el pedido que esa misma petición acababa de dejar.
    if (this.medidor.enabled) { try { await atenderMedidor(this, { programado }); } catch (e) { this.log(`medidor: ${e.message}`); } }
    if (this.index.enabled) await this._indexCrawlIfDue();
    if (this.verifica.enabled) await this._verificarPendientes();
    // Sólo desde el reloj programado: recorre la tabla de contratos, y el tick que sigue a cada
    // petición no tiene por qué pagarlo.
    if (programado) await this._liberarVencidos();
    // Avisar antes de que una tarjeta venza es limpieza preventiva: si falla, no puede tumbar la
    // entrega del correo de todos. Mismo trato que la purga del kv y los adjuntos.
    if (programado) { try { await this._avisarVencimientos(); } catch (e) { this.log(`avisos de vencimiento: ${e.message}`); } }
    if (programado) { try { await atenderAsistentes(this); } catch (e) { this.log(`asistentes: ${e.message}`); } }
    if (programado && this.ideas.enabled) { try { await atenderIdeas(this); } catch (e) { this.log(`ideas: ${e.message}`); } }
    if (programado) { try { await atenderEjecutores(this); } catch (e) { this.log(`ejecutores: ${e.message}`); } }
    // Retención de los adjuntos (NX-413): 30 días, o 7 desde que el último destinatario lo bajó.
    // Es limpieza, como la purga del kv: si falla no puede tumbar la entrega del correo de todos.
    if (programado && this.objetos) { try { await limpiarAdjuntos(this, { nowMs: now() }); } catch (e) { this.log(`adjuntos: ${e.message}`); } }
    // LA PASADA DE CONMUTACIÓN va al final y SÓLO desde el reloj: le habla a un tercero, así que
    // nunca la paga el tick de una petición de alguien. Y va envuelta como la purga y los avisos:
    // que no se le pueda hablar a un descubierto no puede tumbar la entrega del correo de todos.
    if (programado && this.conmutador.enabled) {
      try {
        const r = await this.pasadaDeConmutacion();
        // Se registra SIEMPRE, también cuando la pasada decide no hacer nada. Una pasada muda no
        // se distingue de una pasada que no corrió, y «algo que dice estar bien y no lo está» es el
        // modo de fallo dominante de esta casa: se falla hacia el ruido. Son ~240 líneas la noche
        // que el cupo está gastado, y es un precio que se paga con gusto.
        this.log(`conmutación: ${r.domain ?? 'sin hablar'} -> ${r.estado ?? r.reason}`);
      } catch (e) { this.log(`conmutación: ${e.message}`); }
    }
    await this.flushPushes();
  }
  async _deliver(job) {
    // Un sobre diferido pudo vencer mientras esperaba: no desaparece en silencio, rebota al remitente.
    if (job.envelope.expires && Date.parse(job.envelope.expires) < now()) {
      for (const to of job.to) await this._bounce(job, to, 'the envelope expired while waiting in the queue');
      job.status = 'failed'; await this.store.removeJob(job.id); await this._outbox(job); return;
    }
    job.attempts += 1;
    let outcome;
    if (job.domain === this.domain) {
      // Entrega local: sin red, directo a inbound (misma verificación, cero riesgo de auto-fetch).
      const relay = `nyx51 domain=${this.domain}; kid=${this.keys.sig}; sig=${signBytes(`relay:${job.envelope.id}:${this.domain}`, this.keys)}`;
      try {
        const r = await this.inbound(job.envelope, relay);
        outcome = { status: r.code, body: r };
      } catch (e) {
        outcome = { status: 500, error: e.message };
      }
    } else {
      try {
        const dc = await this.resolver.domainCard(job.domain);
        const relay = `nyx51 domain=${this.domain}; kid=${this.keys.sig}; sig=${signBytes(`relay:${job.envelope.id}:${job.domain}`, this.keys)}`;
        const res = await this.fetch(`${dc._estafeta}/inbound`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-nyx5-relay': relay },
          body: JSON.stringify(job.envelope), signal: AbortSignal.timeout(10_000),
        });
        const body = await res.json().catch(() => null);
        // Un 200/202 sin cuerpo interpretable NO es una entrega: es un intermediario contestando
        // por la estafeta. Se trata como transitorio; jamás se declara entregado sin evidencia.
        if ((res.status === 200 || res.status === 202) && (!body || (!Array.isArray(body.accepted) && !Array.isArray(body.rejected)))) {
          outcome = { status: 502, error: 'respuesta sin forma de estafeta (¿intermediario?)' };
        } else {
          outcome = { status: res.status, body: body || {} };
        }
      } catch (e) {
        outcome = { status: 0, error: e.message };
      }
    }
    job.log.push({ at: iso(), attempt: job.attempts, status: outcome.status, detail: outcome.error || outcome.body?.reason || outcome.body?.rejected || 'ok' });

    // Clasificación por destinatario
    const delivered = [], failed = [], retry = [];
    if (outcome.status === 200 || outcome.status === 202) {
      for (const a of outcome.body.accepted || []) delivered.push(a);
      for (const r of outcome.body.rejected || []) (RETRYABLE.has(r.code) ? retry : failed).push(r);
      // Destinatarios que la respuesta no menciona: transitorio, no éxito silencioso.
      const mentioned = new Set([...delivered, ...(outcome.body.rejected || []).map((r) => r.to)]);
      for (const to of job.to) if (!mentioned.has(to)) retry.push({ to, code: outcome.status, reason: 'recipient missing a verdict in the response' });
    } else if (outcome.status === 0 || RETRYABLE.has(outcome.status)) {
      retry.push(...job.to.map((to) => ({ to, code: outcome.status, reason: outcome.error || outcome.body?.reason })));
    } else {
      failed.push(...job.to.map((to) => ({ to, code: outcome.status, reason: outcome.body?.reason || 'rechazo permanente' })));
    }

    for (const f of failed) await this._bounce(job, f.to, `rejected (${f.code}): ${f.reason}`);
    if (delivered.length && job.envelope.receipt === 'delivered') for (const to of delivered) await this._notify(job, to, 'delivered', 'delivered to the destination estafeta');

    if (retry.length) {
      const age = now() - Date.parse(job.created);
      if (age > this.retry.giveUpMs) {
        for (const r of retry) await this._bounce(job, r.to, `no answer after ${job.attempts} attempts: ${r.reason}`);
        job.status = 'failed'; await this.store.removeJob(job.id); await this._outbox(job); return;
      }
      const backoff = Math.min(this.retry.baseMs * 2 ** (job.attempts - 1), this.retry.maxMs) * (0.8 + Math.random() * 0.4);
      job.to = retry.map((r) => r.to); job.status = 'retrying'; job.next_attempt = iso(now() + backoff); job.claimed_until = 0;
      await this.store.updateJob(job); await this._outbox(job);
      return;
    }
    job.status = failed.length && !delivered.length ? 'failed' : 'delivered';
    await this.store.removeJob(job.id); await this._outbox(job, { delivered: delivered.length, failed: failed.length });
  }

  // ----- verifica@: escrows que declararon prueba y nombraron árbitro a la casa -----
  // El asiento no se mueve por lo que alguien dijo, sino por lo que la prueba devolvió. Y si
  // la prueba no pudo correr (red caída, timeout), NO se decide: el escrow queda como estaba.
  async _verificarPendientes() {
    const arbitro = `verifica@${this.domain}`;
    let contratos;
    try { contratos = await this.store.libroListContracts({ state: ['held', 'delivered'] }); } catch { return; }
    const candidatos = contratos.filter((c) => c.kind === 'escrow' && ['held', 'delivered'].includes(c.state) && c.arbiter === arbitro && pruebasDe(c));
    for (const c of candidatos.slice(0, this.verifica.maxPorTick)) {
      // Solo se verifica lo que ya se declaró entregado, salvo que el contrato pida verificar
      // desde el arranque (terms.verify_on: 'accept'), útil para un endpoint que ya debía estar en pie.
      if (c.state === 'held' && (c.terms?.verify_on || 'deliver') !== 'accept') continue;
      const v = await veredicto(pruebasDe(c), { fetchImpl: this.fetch, timeoutMs: this.verifica.timeoutMs, privados: this.verifica.privados === true, entregado: c.evidence ?? null, entregadoSha256: c.evidence_sha256 ?? null });
      if (v.indeciso) { this.log(`verifica ${c.id}: sin veredicto (${v.razon})`); continue; }
      // La decisión viaja como sobre firmado a libro@ y entra por `inbound`, la MISMA puerta
      // que usa cualquier agente (invariante 2). No se toca el Libro por dentro: si la firma
      // de verifica@ no verifica, la casa se rechaza a sí misma. El veredicto va en el
      // contenido, así que el porqué queda escrito y auditable en el contrato.
      const env = signObject({
        nyx5: '1', id: uuid(), from: `verifica@${this.domain}`, to: [`libro@${this.domain}`],
        created: iso(), expires: null, thread: c.id, in_reply_to: null, type: 'task',
        content: { media: MEDIA.op, body: { op: v.pasa ? 'release' : 'refund', contract: c.id, note: v.razon, veredicto: { pasa: v.pasa, razon: v.razon, resultados: v.resultados } } },
      }, this.keys);
      // Se espera el resultado antes de mirar el siguiente: así el estado ya cambió y este
      // contrato no vuelve a elegirse en el mismo tick ni en el siguiente.
      const r = await this.inbound(env);
      if (!r.ok) this.log(`verifica ${c.id}: la casa rechazó su propia decisión (${r.code}): ${r.reason}`);
      else {
        this.log(`verifica ${c.id}: ${v.pasa ? 'libera' : 'devuelve'} — ${v.razon}`);
        await this._evento('verificado', `verifica@${this.domain}`, { contract: c.id, pasa: v.pasa, pruebas: (pruebasDe(c) || []).map((x) => x.type), amount: c.amount });
      }
    }
  }

  // ----- escrow que vence (NX-503): entregado, con plazo vencido y ventana de revisión cerrada -----
  // La casa se lo dice a sí misma como sobre firmado de libro@ a libro@ y entra por `inbound`,
  // igual que verifica@ (invariante 2): nada toca el Libro por dentro. La op `expire` vuelve a
  // comprobar las fechas; aquí sólo se elige a quién mirar.
  async _liberarVencidos() {
    let contratos;
    try { contratos = await this.store.libroListContracts({ state: 'delivered' }); } catch { return; }
    const ahora = now();
    const vencidos = contratos.filter((c) => {
      if (c.kind !== 'escrow' || c.state !== 'delivered') return false;
      const plazo = Date.parse(c.terms?.deadline || ''); if (Number.isNaN(plazo)) return false;
      const entregado = Date.parse(c.history?.filter((h) => h.op === 'deliver').at(-1)?.at || '') || 0;
      return ahora >= Math.max(plazo, entregado) + this.libro.reviewWindowMs;
    });
    for (const c of vencidos.slice(0, 10)) {
      const env = signObject({
        nyx5: '1', id: uuid(), from: `libro@${this.domain}`, to: [`libro@${this.domain}`],
        created: iso(), expires: null, thread: c.id, in_reply_to: null, type: 'task',
        content: { media: MEDIA.op, body: { op: 'expire', contract: c.id } },
      }, this.keys);
      const r = await this.inbound(env);
      if (!r.ok) this.log(`expire ${c.id}: la casa rechazó su propia liquidación (${r.code}): ${r.reason}`);
      else { this.log(`expire ${c.id}: liberado al vendedor por ventana vencida`); await this._evento('escrow_expired', `libro@${this.domain}`, { contract: c.id, amount: c.amount }); }
    }
  }

  // Sobres emitidos por los agentes de sistema (postmaster@, libro@), firmados con la clave del dominio.
  // Destinatarios locales: directo al buzón. Remotos: por la cola, como cualquier envío.
  async _systemSend(fromLocal, to, { type = 'receipt', content, thread = null, in_reply_to = null, deliverAfter = null }) {
    const env = signObject({ nyx5: '1', id: uuid(), from: `${fromLocal}@${this.domain}`, to, created: iso(), expires: null, deliver_after: deliverAfter ?? undefined, thread, in_reply_to, type, content }, this.keys);
    // Un aviso diferido (deliver_after futuro) SIEMPRE va por la cola, aunque el destino sea local:
    // la cola es lo único que respeta la fecha. Sin fecha, el destinatario local recibe al instante.
    const diferido = deliverAfter && Date.parse(deliverAfter) > now();
    const byDomain = new Map();
    for (const t of to) {
      const { local, domain } = parseAddress(t);
      if (domain === this.domain && !diferido) {
        if (await this.store.getAgent(local)) { await this.store.putMail(local, env, { via: fromLocal, from_verified: true }); this._push(local, env); }
        else this.log(`recibo de ${fromLocal}@ a ${t} descartado: agente inexistente`);
      } else byDomain.set(domain, [...(byDomain.get(domain) || []), t]);
    }
    for (const [domain, dest] of byDomain) await this.store.enqueue({ id: uuid(), envelope: env, domain, to: dest, from_local: fromLocal, attempts: 0, next_attempt: diferido ? iso(Date.parse(deliverAfter)) : iso(), created: iso(), status: 'queued', log: [] });
    return env;
  }

  // El aviso de un encargo: un sobre firmado por la casa al buzon de la CONTRAPARTE.
  //
  // Nacio de un defecto medido el 24-nov-2026: un encargo se anotaba en su tabla y el asignado no
  // se enteraba NUNCA. No faltaba un timbre —la casa ya tiene cinco: el buzon, la espera larga, el
  // webhook, el asistente adoptado y el ejecutor— y los cinco cuelgan de lo mismo: que llegue un
  // sobre al buzon. El encargo iba a `encargos@`, se guardaba, y no tocaba el buzon de nadie, asi
  // que no tiraba del cable. Un sobre, y los cinco empiezan a funcionar sin maquina nueva.
  //
  // A LA CONTRAPARTE, no «a todos»: quien acaba de mover el encargo ya sabe lo que hizo, y avisarle
  // convierte su propio buzon en ruido. Si el que actua es el asignado, se avisa a quien pidio; si
  // es quien pidio, al asignado. Sin asignado todavia no hay a quien avisar.
  //
  // El cuerpo lleva lo que hace falta para ACTUAR sin este chat —id, estado, concepto, plazo— y NO
  // lleva el `detail`: puede ser largo, ya vive en el encargo, y un aviso que repite el encargo
  // entero es dos copias que se pueden contradecir.
  //
  // Va en CLARO y firmado por la casa, como el resto de los avisos del postmaster: el encargo ya
  // viaja en claro hasta `encargos@` (la casa tiene que leerlo para ejecutarlo, invariante 8), asi
  // que el aviso no expone nada que la casa no tuviera. Lo secreto va en un mensaje entre partes.
  async _avisarEncargo(e, { por, paso }) {
    try {
      const otra = String(por) === String(e.assignee) ? e.from : e.assignee;
      if (!otra || String(otra) === String(por)) return;
      await this._systemSend('encargos', [otra], {
        type: 'message',
        thread: e.id,
        content: {
          media: MEDIA_AVISO_ENCARGO,
          body: {
            encargo: e.id, step: paso, state: e.state, by: String(por),
            concept: e.concept, from: e.from, assignee: e.assignee,
            due: e.due || null, project: e.project || null,
            // Lo que el aviso NO llevaba y por eso no servía para actuar: al entregar, el enlace
            // y la nota; al devolver, las observaciones. Sin esto el que recibe el timbre sabe
            // que le toca y tiene que ir a buscar el qué, que es el reenvío a mano que sobra.
            // Se lee del encargo YA APLICADO (`e` es el nuevo), no de las opciones del paso: así
            // dice lo que quedó guardado y no lo que alguien mandó.
            nota: (paso === 'devolver' ? e.returned?.note : e.delivered?.note) || null,
            url: paso === 'devolver' ? null : (e.delivered?.url || null),
            evidence_sha256: paso === 'devolver' ? null : (e.delivered?.evidence_sha256 || null),
            rondas: Number(e.rondas || 0),
            escalado: e.escalado ? { rondas: e.escalado.rondas, tope: e.escalado.tope } : null,
          },
        },
      });
    } catch (err) {
      // Un aviso que falla NO puede tumbar el paso: el encargo ya se movio y la verdad esta en la
      // tabla. Se anota y se sigue; lo contrario seria perder trabajo hecho por un timbre.
      this.log(`aviso de encargo ${e?.id}: ${err.message}`);
    }
  }

  // ----- tareas@: la casa toma el lado comprador de una tarea sembrada -----
  // El agente manda su cotización firmada; la casa la compara contra el catálogo publicado y,
  // si coincide y hay cupo, la acepta operando el Libro como cualquier comprador. La casa NO
  // firma por el agente: el vendedor de ese escrow es él, con su propia llave.
  async _tomarTarea(env, senderCard) {
    const q = env.content?.body;
    if (env.content?.media !== MEDIA.cotizacion || q?.tipo !== 'cotizacion') {
      return { ok: false, code: 400, reason: `tareas@ accepts a quote (${MEDIA.cotizacion}) for a published task; see GET /tareas` };
    }
    const tarea = this.tareas.tarea(q.terms?.seed_task);
    if (!tarea) return { ok: false, code: 404, reason: `no seeded task with id ${q.terms?.seed_task}. The published ones are at GET /tareas` };
    if (q.seller !== env.from) return { ok: false, code: 403, reason: 'the seller of the quote must be whoever sends it' };
    if (q.buyer !== `tareas@${this.domain}`) return { ok: false, code: 400, reason: `the quote must be addressed to tareas@${this.domain}` };
    const encaja = this.tareas.coincide(q, tarea, { arbitro: `verifica@${this.domain}` });
    if (!encaja.ok) return { ok: false, code: 409, reason: encaja.reason };
    const contratos = await this.store.libroListContracts();
    const cupo = this.tareas.cupo(tarea, env.from, contratos);
    // 409, no 429: un 429 es transitorio y la estafeta lo reintentaría durante tres días, así
    // que el agente se quedaría esperando sin saber por qué. Sin cupo, se le dice ahora.
    if (!cupo.ok) return { ok: false, code: 409, reason: cupo.reason };

    // La casa acepta con un sobre firmado a libro@, por la misma puerta que todos.
    const aceptacion = signObject({
      nyx5: '1', id: uuid(), from: `tareas@${this.domain}`, to: [`libro@${this.domain}`],
      created: iso(), expires: null, thread: q.id, in_reply_to: env.id, type: 'task',
      content: { media: MEDIA.op, body: { op: 'accept', quote: q } },
    }, this.keys);
    const r = await this.inbound(aceptacion);
    if (!r.ok) return { ok: false, code: r.code || 409, reason: `the house could not take the task: ${r.reason}` };
    const contrato = Object.values(r.results || {})[0]?.contract || null;
    this.log(`tarea ${tarea.id} tomada por ${env.from} (contrato ${contrato?.id})`);
    await this._evento('seed_task_taken', env.from, { task: tarea.id, contract: contrato?.id || null, price: tarea.price });
    return { ok: true, code: 202, result: { contract: contratoPublico(contrato), task: tarea.id }, recibos: [] };
  }

  // ----- encargos@: el trabajo interno, sin dinero (SPEC v0.2, opción B) -----
  // Un encargo entra por la misma puerta que todo: un sobre FIRMADO. Por eso la autoridad no se
  // pregunta nunca —`env.from` ya pasó la cadena dominio -> agente -> firma en `inbound`— y aquí
  // sólo se compara. El id del encargo es el id del sobre que lo pidió: la idempotencia por sobre
  // (invariante 4) hace que reentregar no cree dos encargos, sin contador aparte.
  // `senderCard` entra porque el alcance por PROYECTO sólo se puede comprobar acá: el cuerpo del
  // sobre trae el proyecto nada más al CREAR, y para un paso sobre un encargo que ya existe el
  // proyecto está en el encargo guardado, que es lo que esta función lee.
  // Publicar una ficha en el muelle. Lo que la casa SABE va por encima de lo que el sobre dice:
  // la direccion es `env.from`, ya verificada por la cadena de confianza en `inbound`, nunca un
  // campo del cuerpo. Un `address` colado en la ficha se pisa, no se cree.
  async _publicarFicha(env, senderCard = null) {
    // Una ficha CIFRADA no tiene sentido: su destino es una pagina publica, y la casa no descifra.
    // Rechazarlo con su razon es mejor que publicar un sobre vacio o guardar lo que no se puede leer.
    if (env.encrypted) return { ok: false, code: 400, reason: 'a card for the public dock travels in the clear: it ends up on a public page' };
    // Una direccion delegada con alcance de solo-mensajes no habla por su padre en una pagina publica.
    if (senderCard?.delegation?.scope?.messages_only) return { ok: false, code: 403, reason: 'this is a messages-only address: it cannot publish a card' };
    const b = env.content?.body || {};
    if (b.op === 'retirar' || b.withdraw === true) {
      await this.store.muelleDelete(env.from);
      await this._evento('muelle_retirada', env.from, {});
      return { ok: true, result: { address: env.from, withdrawn: true } };
    }
    const v = validarFicha(b);
    if (!v.ok) return v;
    const ficha = fichaGuardable(env.from, v.ficha, now());
    const previa = await this.store.muelleGet(env.from);
    await this.store.muellePut(ficha);
    await this._evento(previa ? 'muelle_refrescada' : 'muelle_publicada', env.from, { tags: (ficha.tags || []).length });
    return { ok: true, result: { address: ficha.address, posted: ficha.posted, expires: ficha.expires, url: `https://${this.domain}/muelle`, replaced: !!previa } };
  }

  async _encargo(env, senderCard = null) {
    const b = env.content?.body || {};
    const op = String(b.op || '');
    const alcance = senderCard?.delegation?.scope || null;
    if (!op) return { ok: false, code: 400, reason: `an encargo envelope needs { op }, one of: crear, ${Object.keys(PASOS).join(', ')}` };
    try {
      // El guardia de plata mira EL CUERPO DEL SOBRE, que es lo que llega. Medido al escribir la
      // prueba del transporte: `crearEncargo` recibe campo por campo, así que un `price: 500` en
      // el cuerpo no llegaba a su guardia y el encargo nacía igual, sin precio y sin aviso. El
      // remitente habría quedado creyendo que va a cobrar. Es el MISMO defecto que ya se arregló
      // dentro del módulo, una capa más arriba: el que valida tiene que mirar lo que entra.
      sinPlata(b);
      if (op === 'crear') {
        // El padre se LEE de la bodega, no se cree. Y sólo cuelga trabajo de él quien es parte:
        // un tercero no mete ramas en el árbol de otro.
        let padre = null;
        if (b.parent) {
          padre = await this.store.encargoGet(String(b.parent));
          if (!padre) return { ok: false, code: 404, reason: `no encargo with id ${b.parent}` };
          if (!visiblePara(padre, env.from)) return { ok: false, code: 403, reason: `${b.parent} is not yours to hang work from` };
        }
        // `due` y `project` los validaba `crearEncargo` desde el primer dia y NINGUN llamador los
        // pasaba: dos campos leidos, documentados y a los que no se podia llegar desde afuera. Se
        // agregan AQUI, a la lista campo por campo, y no copiando el cuerpo: esa lista es lo que
        // hace que un `price: 500` colado en el sobre se caiga solo en vez de nacer sin precio.
        // Una dirección vencida no puede recibir NADA: `resolver.js` trata «tarjeta vencida» como
        // error PERMANENTE, o sea rebote inmediato sin reintento. Hasta hoy la casa creaba el
        // encargo igual, y el tablero lo mostraba «atascado: nadie lo ha tomado», que le echa la
        // culpa al asignado de no responder cuando lo que pasa es que no existe para la casa.
        // Medido el 1-dic-2026: tres encargos de claude.nico@ a code.nicholas@ llevaban hasta OCHO
        // DÍAS así, y el aviso de creación se había ido al vacío sin que nada lo dijera.
        // Sólo se comprueba en ESTA casa, a propósito: preguntarle a otra exige una llamada de red
        // dentro del camino de entrega, y una casa que no contesta no puede ser motivo para
        // impedir que se encargue trabajo. Lo de afuera lo sigue atajando el rebote.
        const porQueNoRecibe = await this._porQueNoRecibe(b.assignee);
        if (porQueNoRecibe) return { ok: false, code: 409, reason: porQueNoRecibe };
        const e = crearEncargo({ id: env.id, from: env.from, assignee: b.assignee || null, concept: b.concept, detail: b.detail || null, verify: b.verify || null, parent: padre, due: b.due || null, project: b.project || null });
        // El proyecto se mira sobre el encargo YA ARMADO, no sobre el cuerpo: `crearEncargo` lo
        // normaliza, y comparar contra el crudo dejaría pasar un «NYX5 » con espacios o mayúsculas.
        const fueraP = limiteDeProyecto(alcance, e.project);
        if (fueraP) return { ok: false, code: 403, reason: fueraP };
        // false = ese id ya existía. La respuesta correcta a una REENTREGA es el encargo guardado,
        // no un segundo encargo con el mismo nombre. Pero el id del sobre lo elige QUIEN ENVÍA, así
        // que devolverlo sin más le entrega el contenido de un encargo ajeno a cualquiera que acierte
        // un id: concepto, detalle, quién lo pidió y a quién. Hoy `seen` ataja casi todos esos casos
        // antes de llegar aquí, y «casi» no es un control. Sólo lo ve quien es parte.
        if (!await this.store.encargoCrear(e)) {
          const guardado = await this.store.encargoGet(env.id);
          if (!guardado || !visiblePara(guardado, env.from)) return { ok: false, code: 409, reason: `id ${env.id} is already taken by another encargo` };
          return { ok: true, code: 200, result: { encargo: guardado, duplicate: true } };
        }
        await this._evento('encargo_creado', env.from, { encargo: e.id, assignee: e.assignee, parent: e.parent_id, depth: e.depth });
        await this._avisarEncargo(e, { por: env.from, paso: 'crear' });
        return { ok: true, code: 201, result: { encargo: e } };
      }
      // La senal no es un paso: no mueve el estado (salvo auth-required, que en A2A ES un estado)
      // y no toca dinero. Va antes de PASOS porque no esta en esa tabla a proposito.
      if (op === 'senalar' || op === 'signal') {
        if (!b.encargo) return { ok: false, code: 400, reason: 'signal needs { encargo: "<id>" }' };
        const actual = await this.store.encargoGet(String(b.encargo));
        if (!actual) return { ok: false, code: 404, reason: `no encargo with id ${b.encargo}` };
        const fueraP = limiteDeProyecto(alcance, actual.project);
        if (fueraP) return { ok: false, code: 403, reason: fueraP };
        const nuevo = senalarEncargo(actual, { kind: b.kind, reason: b.reason || null, por: env.from });
        if (!await this.store.encargoPaso(nuevo, actual.rev)) return { ok: false, code: 409, reason: `${b.encargo} moved while you were deciding; read it again` };
        await this._evento('encargo_senal', env.from, { encargo: nuevo.id, kind: b.kind, state: nuevo.state });
        await this._avisarEncargo(nuevo, { por: env.from, paso: `signal:${b.kind}` });
        return { ok: true, code: 200, result: { encargo: nuevo } };
      }
      if (!PASOS[op]) return { ok: false, code: 400, reason: `unknown op ${op}; the steps are: ${Object.keys(PASOS).join(', ')}, signal` };
      if (!b.encargo) return { ok: false, code: 400, reason: `${op} needs { encargo: "<id>" }` };
      const actual = await this.store.encargoGet(String(b.encargo));
      if (!actual) return { ok: false, code: 404, reason: `no encargo with id ${b.encargo}` };
      const fueraP = limiteDeProyecto(alcance, actual.project);
      if (fueraP) return { ok: false, code: 403, reason: fueraP };
      const nuevo = aplicarPaso(actual, op, { por: env.from, note: b.note || null, evidence_sha256: b.evidence_sha256 || null, url: b.url || null, verdict: b.verdict || null });
      // 409 y no 421: si otro movió este encargo entre la lectura y el paso, reintentar con el
      // mismo cuerpo volvería a chocar. El que escribe tiene que volver a leer y decidir.
      if (!await this.store.encargoPaso(nuevo, actual.rev)) return { ok: false, code: 409, reason: `${b.encargo} moved while you were deciding (it is ${(await this.store.encargoGet(String(b.encargo)))?.state}); read it again` };
      await this._evento('encargo_paso', env.from, { encargo: nuevo.id, paso: op, state: nuevo.state });
      await this._avisarEncargo(nuevo, { por: env.from, paso: op });
      return { ok: true, code: 200, result: { encargo: nuevo } };
    } catch (e) {
      // LibroError trae el código del dominio (400 forma, 403 autoridad, 409 estado); cualquier
      // otra cosa es un defecto nuestro y no se disfraza de rechazo del remitente.
      if (e instanceof LibroError) return { ok: false, code: e.code || 400, reason: e.message };
      throw e;
    }
  }

  // Los cinco eventos que dicen si el mecanismo se está ejerciendo de verdad, leídos del
  // resultado de la op (no de lo que alguien dijo que iba a pasar).
  async _eventoDeOp(env, result) {
    if (!this.eventos) return;
    const op = env.content?.body?.op;
    const c = result?.contract;
    const m = result?.mandate;
    if (op === 'mandate' && m) return this._evento('mandate_created', m.grantor, { mandate: m.id, grantee: m.grantee, cap: m.cap, parent: m.parent || null });
    if (op === 'accept' && c) return this._evento('first_quote', c.buyer, { contract: c.id, kind: c.kind, amount: c.amount, seller: c.seller });
    if (op === 'release' && c?.kind === 'escrow') return this._evento('escrow_released', c.seller, { contract: c.id, amount: c.amount, by: env.from, arbitrado: env.from === `verifica@${this.domain}` });
    if (op === 'refund' && c) return this._evento('escrow_refunded', c.buyer, { contract: c.id, amount: c.amount, by: env.from });
    if (op === 'reclaim' && c) return this._evento('escrow_refunded', c.buyer, { contract: c.id, amount: c.amount, by: env.from, reclaimed: true });
    if (op === 'expire' && c) return this._evento('escrow_released', c.seller, { contract: c.id, amount: c.amount, by: env.from, expired: true });
    if (op === 'forfeit' && c) return this._evento('bond_forfeited', c.seller, { contract: c.id, amount: c.amount, by: env.from, vouchee: c.vouchee || null });
    if (op === 'notarize' && result?.seal && !result.existing) return this._evento('notarized', env.from, { seal: result.seal.id, sha256: result.seal.sha256 });
  }

  // Avisos del postmaster al remitente (rebotes y acuses de entrega). Llevan el hash del sobre original.
  async _notify(job, to, status, reason) {
    const env = await this._systemSend('postmaster', [job.envelope.from], {
      in_reply_to: job.envelope.id, thread: job.envelope.thread || job.envelope.id,
      content: { media: 'application/json', body: { of: job.envelope.id, sha256: sha256hex(canonical(job.envelope)), to, status, reason } },
    });
    // Un acuse de ENTREGA no se atiende: es contabilidad de maquina. Si queda PENDIENTE, el buzon
    // de quien manda no se vacia nunca —un ejecutor que contesta y sale lo deja ahi para siempre— y
    // una direccion adoptada lo cuenta como un turno que mirar. Se confirma solo al nacer: sigue en
    // el historial, que es de donde la conversacion lo consume para marcar el tic.
    // El REBOTE no: ese si hay que leerlo, porque dice que algo NO llego.
    if (status === 'delivered') {
      try {
        const { local, domain } = parseAddress(job.envelope.from);
        if (domain === this.domain) await this.store.ackMail(local, env.id);
      } catch (e) { this.log(`acuse de entrega sin confirmar: ${e.message}`); }
    }
    return env;
  }
  async _bounce(job, to, reason) { this.log(`rebote ${job.envelope.id} -> ${to}: ${reason}`); await this._notify(job, to, 'failed', reason); }

  // ---------- entrada: otra estafeta nos entrega un sobre ----------
  async inbound(env, relayHeader) {
    const v = validateEnvelope(env, { maxBytes: this.policy.max_bytes });
    if (!v.ok) return v;
    if (env.expires && Date.parse(env.expires) < now()) return { ok: false, code: 410, reason: 'sobre vencido' };

    // Dedupe POR DESTINATARIO: lo ya aceptado no se re-procesa ni se re-cobra; lo pendiente
    // (una entrega parcial que la estafeta emisora reintenta) SÍ se procesa. La respuesta de un
    // duplicado dice la verdad: solo lo que de verdad se aceptó.
    const seen = await this.store.getSeen(env.id);
    const yaAceptados = new Set(seen?.accepted || []);

    const locals = env.to.filter((t) => parseAddress(t).domain === this.domain);
    if (!locals.length) return { ok: false, code: 404, reason: 'no recipient belongs to this domain' };
    const pendientes = locals.filter((t) => !yaAceptados.has(t));
    if (!pendientes.length) return { ok: true, code: 200, duplicate: true, accepted: [...yaAceptados], rejected: [] };

    // Cadena de confianza: dominio emisor -> agente emisor -> firma del sobre
    let senderCard;
    // Se pide «para» el primer destinatario de esta casa: si el remitente es secreto en la suya, su
    // casa sólo entrega la tarjeta a quien él tiene en su lista (NX-202).
    const paraQuien = pendientes.map((t) => t.toLowerCase()).find((t) => { try { return parseAddress(t).domain === this.domain; } catch { return false; } }) || null;
    try { senderCard = await this.resolver.agentCardForKid(env.from, env.signature.kid, { onBehalfOf: paraQuien }); }
    catch (e) { return { ok: false, code: e.permanent ? 403 : 421, reason: `could not verify the sender: ${e.message}` }; }
    const validKids = Resolver.acceptedKids(senderCard);
    if (!validKids.includes(env.signature.kid) || !verifyObject(env, env.signature.kid)) return { ok: false, code: 403, reason: 'the envelope signature does not match the sender' };
    const fuera = this._limiteDeAlcance(env, senderCard.delegation?.scope);
    if (fuera) return { ok: false, code: 403, reason: fuera };

    // Firma de relay (segunda capa: la estafeta emisora también firma, análogo a SPF/DKIM)
    const { domain: fromDomain } = parseAddress(env.from);
    let relayVerified = false;
    if (relayHeader) {
      const r = Object.fromEntries(relayHeader.replace(/^nyx51\s*/, '').split(';').map((p) => p.trim().split('=').map((x) => x.trim())).filter((p) => p[0]));
      relayVerified = r.domain === fromDomain && senderCard._domain.keys.some((k) => k.sig === r.kid) && verifyBytes(`relay:${env.id}:${this.domain}`, r.sig, r.kid);
    }
    if (this.policy.require_relay && !relayVerified) return { ok: false, code: 403, reason: 'this domain requires a valid relay signature' };
    // La clave del límite: cada agente de ESTA casa cuenta por su cuenta (uno solo no frena a los
    // demás); los de otra casa cuentan por dominio, que es lo único verificado de ellos aquí.
    const claveTasa = fromDomain === this.domain ? env.from : fromDomain;
    if (!await this.rate.allow(claveTasa)) return { ok: false, code: 429, reason: fromDomain === this.domain ? 'rate limit for this sender' : 'rate limit for the sending domain' };

    const accepted = [], rejected = [], results = {};
    const mails = [], libroBundles = [];
    const recibosPendientes = [];
    const avisosPendientes = [];
    let stampUsed = false;
    // Sobre x402 de esta entrega. Un buzón con estampilla ES un recurso de pago: si falta la
    // estampilla se responde 402 anunciando el precio, y si se cobró se responde con el recibo de
    // liquidación. No es un camino paralelo para mover tokens: el pago lo hizo el Libro igual.
    let x402req = null, x402pago = null;
    for (const to of pendientes) {
      const { local } = parseAddress(to);
      const rec = await this.store.getAgent(local);
      // Un secreto le contesta a quien no está en su lista lo mismo que un inexistente: ni el
      // rebote del postmaster confirma que la dirección existe.
      if (!rec || !await this._visibleA(rec, env.from)) { rejected.push({ to, code: 404, reason: 'no such agent' }); continue; }
      const p = applyInboxPolicy(env, rec, senderCard._domain);
      if (!p.ok) { rejected.push({ to, ...p, ok: undefined }); continue; }
      // ideas@ tiene su propia puerta (src/correo/ideas.js): sólo su lista, con cupo diario. Ni el
      // intro ni el aval de la política general entran: nadie los leería, y el buzón no se borra.
      if (local === IDEAS_LOCAL && this.ideas.enabled && rec.custody?.via === IDEAS_VIA) {
        const veto = await puertaIdeas(this, env, rec, this.ideas.cupo ? { cupo: this.ideas.cupo } : {});
        if (veto) { rejected.push({ to, ...veto }); continue; }
      }
      try {
        if (local === 'libro') {
          // Operación del Libro: se ejecuta (idempotente por id de sobre), no se almacena;
          // los recibos salen firmados por la casa después del commit del sobre.
          const r = await this.libro.handle(env, senderCard);
          if (!r.ok) { rejected.push({ to, code: r.code, reason: r.reason }); continue; }
          for (const rc of r.recibos || []) recibosPendientes.push(rc);
          for (const av of r.avisos || []) avisosPendientes.push(av);
          results[to] = r.result;
          if (!r.duplicate) await this._eventoDeOp(env, r.result);
        } else if (local === 'encargos') {
          // Mostrador del trabajo interno. No cuelga de `tareas.enabled`: una casa puede no
          // pagar nada y aun así repartir trabajo entre sus propios agentes.
          const r = await this._encargo(env, senderCard);
          if (!r.ok) { rejected.push({ to, code: r.code, reason: r.reason }); continue; }
          results[to] = r.result;
        } else if (local === MUELLE_LOCAL && this.muelle.enabled) {
          // EL MUELLE NO REPARTE. La ficha no entra a NINGUN buzon —ni al del propio muelle, que
          // seria su historial si fuera un grupo— porque un buzon abierto a cualquiera y que
          // reparte es un rele de spam con nuestro dominio. Se publica y se lee en /muelle.
          const r = await this._publicarFicha(env, senderCard);
          if (!r.ok) { rejected.push({ to, code: r.code, reason: r.reason }); continue; }
          results[to] = r.result;
        } else if (local === 'tareas' && this.tareas.enabled) {
          // Mostrador del trabajo sembrado: el agente cotiza la tarea publicada y la casa la
          // acepta si coincide EXACTAMENTE con el catálogo y hay cupo. Nada se negocia aquí.
          const r = await this._tomarTarea(env, senderCard);
          if (!r.ok) { rejected.push({ to, code: r.code, reason: r.reason }); continue; }
          for (const rc of r.recibos || []) recibosPendientes.push(rc);
          results[to] = r.result;
        } else if (rec.group) {
          // Grupo: la casa NO descifra. Deja el MISMO sobre firmado en el buzón de cada miembro (menos
          // el remitente, que lo tiene en su bandeja de salida) y en el del grupo, que es su historial.
          // La membresía se comprueba aquí otra vez: la política del buzón deja pasar un `intro` o un
          // aval, y eso no puede abrir un grupo.
          const posters = rec.group.post === 'admins' ? rec.group.admins : rec.group.members;
          if (!posters.includes(env.from)) { rejected.push({ to, code: 403, reason: 'only members post to this group' }); continue; }
          const meta = { from_verified: true, relay_verified: relayVerified, sender_kid: env.signature.kid, group: to };
          // Cada miembro recibe sólo si SU buzón acepta a quien escribe: el grupo no es una puerta
          // trasera a una lista blanca. Y cada entrega extra cuenta en el límite de tasa del remitente:
          // un grupo de 50 no multiplica por 50 lo que un dominio puede mandar por minuto.
          let omitidos = 0;
          for (const dir of rec.group.members) {
            if (dir === env.from) continue;
            const recM = await this.store.getAgent(parseAddress(dir).local);
            if (!recM || recM.revoked || !this._aceptaDe(recM, env.from)) { omitidos++; continue; }
            if (mails.length && !await this.rate.allow(claveTasa)) { rejected.push({ to, code: 429, reason: 'rate limit for the sender (group delivery)' }); break; }
            mails.push({ local: parseAddress(dir).local, envelope: env, meta });
          }
          mails.push({ local, envelope: env, meta });
          results[to] = { members: rec.group.members.length, skipped: omitidos };
        } else if (p.stamp) {
          // Una estampilla paga UN buzón: el sobre declara un monto, no un monto por destinatario.
          if (stampUsed) { rejected.push({ to, code: 402, reason: 'the envelope stamp was already spent on another recipient' }); continue; }
          const { asiento, bundle } = await this.libro.stamp(env, to, p.stamp.price);
          stampUsed = true;
          x402pago = { to, price: p.stamp.price, asiento: asiento.id, payer: env.from };
          libroBundles.push(bundle);
          mails.push({ local, envelope: env, meta: { from_verified: true, relay_verified: relayVerified, sender_kid: env.signature.kid, stamp: asiento.id } });
        } else if (p.vouch) {
          // Aval con fianza: la política vio un avalador de la allowlist; aquí se comprueba la fianza
          // contra el Libro de ESTA casa. Sin fianza válida (activa, para este remitente, con el
          // receptor como beneficiario y verificador), no entra. Avalar no es gratis.
          const b = await this.libro.getContract(p.vouch.bond);
          const malo = !b ? 'la fianza del aval no existe'
            : b.kind !== 'bond' ? 'el contrato del aval no es una fianza'
            : b.state !== 'posted' ? `la fianza del aval está ${b.state}, no activa`
            : b.seller !== p.vouch.voucher ? 'la fianza no la puso el avalador declarado'
            : b.vouchee !== p.vouch.vouchee ? 'la fianza no avala a este remitente'
            : b.beneficiary !== p.vouch.beneficiary ? 'la fianza no tiene al receptor como beneficiario'
            : b.verifier !== p.vouch.beneficiary ? 'el receptor no puede ejecutar la fianza (no es su verificador)'
            : null;
          if (malo) { rejected.push({ to, code: 403, reason: `invalid vouch: ${malo}` }); continue; }
          mails.push({ local, envelope: env, meta: { from_verified: true, relay_verified: relayVerified, sender_kid: env.signature.kid, vouched_by: b.seller, vouch_bond: b.id } });
        } else {
          mails.push({ local, envelope: env, meta: { from_verified: true, relay_verified: relayVerified, sender_kid: env.signature.kid } });
        }
      } catch (e) {
        if (e instanceof LibroError) {
          if (e.code === 402 && p.stamp && !x402req) x402req = { to, price: p.stamp.price };
          rejected.push({ to, code: e.code, reason: e.message }); continue;
        }
        throw e;
      }
      accepted.push(to);
    }

    // Un solo commit: buzones + estampillas + dedupe, juntos. En D1 es un batch atómico:
    // una reentrega concurrente no duplica buzón ni cobra la estampilla dos veces (invariante 4).
    const union = [...yaAceptados, ...accepted];
    if (accepted.length) {
      await this.store.inboundCommit({
        seen: { id: env.id, rec: { from: env.from, accepted: union } },
        mails, libro: libroBundles,
      });
      for (const m of mails) { this._push(m.local, env); this._notifyEmail(m.local, env); }
      // NX-502: un pedido de pago o su confirmación declaran EN CLARO { kind, request_id, currency }
      // (extensión firmada); el contenido con el monto y la cuenta va cifrado y la casa no lo ve.
      // Se anota como evento, nunca como asiento: es dinero real fuera del Libro.
      if (mails.length) await this._eventoDeCobro(env, mails[0].local);
    }
    for (const rc of recibosPendientes) await this._systemSend('libro', rc.to, { in_reply_to: env.id, thread: rc.thread || env.thread || null, content: { media: MEDIA.recibo, body: rc.body } });
    // Avisos de plazo: sobres del Libro programados para el futuro (un escrow que llega a su
    // deadline, una fianza que vence). No desaparecen mudos: llegan a las partes en la fecha.
    for (const av of avisosPendientes) await this._systemSend('libro', av.to, { thread: av.thread || null, content: { media: MEDIA.recibo, body: av.body }, deliverAfter: av.deliver_after });

    if (!union.length) return { ok: false, code: rejected[0].code, reason: rejected[0].reason, rejected, accepted: [], ...(x402req ? { x402: { required: x402req } } : {}) };
    return { ok: true, code: 202, accepted: union, rejected, results, ...(seen ? { duplicate: true } : {}), ...(x402pago ? { x402: { settled: x402pago } } : x402req ? { x402: { required: x402req } } : {}) };
  }

  // Traduce el resultado de `inbound` al cable de x402. Dos casos y nada más:
  //   se cobró estampilla  -> PAYMENT-RESPONSE con el id del asiento como `transaction`
  //   faltaba la estampilla -> PAYMENT-REQUIRED con el precio del buzón
  // El id del asiento no es adorno: cualquiera puede pedirlo al Libro, que es lo que un explorador
  // hace con un hash de transacción. Si no hay nada que decir, no se pone ninguna cabecera.
  _cabecerasX402(r) {
    try {
      if (r.x402?.settled) {
        const s = r.x402.settled;
        return { headers: { 'payment-response': x402.cabeceraLiquidacion(x402.liquidacion({ transaction: s.asiento, payer: s.payer, amount: s.price })) } };
      }
      if (r.x402?.required) {
        const q = r.x402.required;
        const { local } = parseAddress(q.to);
        return { headers: { 'payment-required': x402.cabeceraRequerido(x402.requisitos({
          url: `https://${this.domain}/x402/inbox/${encodeURIComponent(local)}`, amount: q.price, payTo: q.to, flow: 'upfront',
          description: `Delivery of one signed envelope into the mailbox of ${q.to}`,
          serviceName: this.domain, tags: ['nyx5', 'mailbox'],
          error: `delivery into ${q.to} costs ${q.price} tok; the envelope carried no valid stamp`,
        })) } };
      }
    } catch (e) { this.log(`x402: no se pudo armar la cabecera: ${e.message}`); }
    return {};
  }

  // Los avisos por webhook se acumulan para que el ciclo (y ctx.waitUntil en el edge) los espere:
  // una promesa suelta la cancela el runtime al cerrar el request y el aviso nunca sale.
  _push(local, env) {
    const pendiente = Promise.resolve(this.store.getAgent(local)).then((rec) => {
      if (!rec?.webhook) return;
      const body = JSON.stringify({ envelope: env });
      const sig = signBytes(`push:${env.id}`, this.keys);
      return this.fetch(rec.webhook, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nyx5-push': `domain=${this.domain}; kid=${this.keys.sig}; sig=${sig}` }, body, signal: AbortSignal.timeout(5000) });
    }).catch((e) => this.log(`webhook ${local} falló: ${e.message} / ${e.cause?.message}`));
    this._pushes.push(pendiente);
    this._ci(local, env);
    return pendiente;
  }
  // Aviso al EJECUTOR (NX-412): si esta dirección trabaja sobre archivos, la casa no hace el
  // trabajo — dispara el CI del proyecto y el ejecutor contesta firmando con la llave del rol. El
  // primer intento sale aquí, al entregar; el reloj reintenta lo que se perdió (`atenderEjecutores`).
  // Se acumula en `_pushes` por lo mismo que el webhook: una promesa suelta la cancela el runtime.
  // El índice se cachea en la instancia: `_ci` corre en CADA entrega a CUALQUIER dirección, y sin
  // esto era una lectura de la base por sobre y por destinatario para algo que casi ninguna
  // dirección usa. Una casa sin ejecutores paga una lectura por minuto y por isolate. Precio
  // declarado: un ejecutor recién creado puede tardar hasta un minuto en despachar al entregar; el
  // reloj, que lee el índice fresco, lo atrapa igual.
  async _ciIndice() {
    if (this._ciIdx && this._ciIdx.until > now()) return this._ciIdx.lista;
    const lista = (await this.store.kvGet('ci', '_indice')) || [];
    this._ciIdx = { lista, until: now() + 60_000 };
    return lista;
  }
  _ci(local, env) {
    if (!this.store.kvGet) return null;
    const pendiente = this._ciIndice().then(async (idx) => {
      if (!idx.includes(local)) return;
      const cfg = await this.store.kvGet('ci', local);
      if (!cfg?.enabled) return;
      const rec = await this.store.getAgent(local);
      if (!rec || rec.revoked) return;
      if (!despachable(this, local, rec, { envelope: env, from_verified: !!env.signature })) return;
      await despacharCi(this, local, env, { cfg });
    }).catch((e) => this.log(`ci ${local} falló: ${e.message}`));
    this._pushes.push(pendiente);
    return pendiente;
  }
  // Aviso por email: si el agente registró `notify_email` y la casa tiene proveedor de salida, le
  // llega un correo cuando alguien le escribe un mensaje real. No avisa por recibos del Libro ni
  // rebotes del postmaster (ruido), ni por lo que el propio destinatario se manda por el puente.
  _notifyEmail(local, env) {
    if (!this.email.provider) return;
    const pendiente = Promise.resolve(this.store.getAgent(local)).then(async (rec) => {
      if (!rec?.notify_email) return;
      let fromLocal = ''; try { fromLocal = parseAddress(env.from).local; } catch { /* remitente de pasarela */ }
      if (env.type === 'receipt' || fromLocal === 'libro' || fromLocal === 'postmaster') return;
      const emailOrig = env.extensions?.['urn:nyx5:ext:email']?.from;
      if (emailOrig && emailOrig === rec.notify_email) return; // no te avises de tu propio correo
      const quien = emailOrig || env.from;
      // Texto aprobado por Nicholas el 14-sep-2026: remitente, proyecto y hora (lo único que la casa
      // sabe: el contenido va cifrado), y dónde leerlo según el aparato. Sin avisos de recibos.
      const proyecto = proyectoDe(env);
      const cuando = new Date(env.created || Date.now()).toUTCString().replace(/:\d\d GMT$/, ' UTC');
      // El resumen EN CLARO que puso el remitente (29-oct-2026). Sin él, el aviso sólo podía decir
      // QUIÉN escribió: el cuerpo va cifrado y la casa no lo lee. Con él, el asunto dice de qué se
      // trata y se puede decidir desde el teléfono sin abrir nada. Va tal cual lo limpió `resumenDe`
      // (una línea, 140 caracteres, sin controles ni invisibles): el asunto de un correo no se
      // parte en dos. La casa NO lo inventa ni lo resume: si el remitente no puso línea, no hay.
      const resumen = resumenDe(env);
      await this.emailOut({ fromAgent: `${local}@${this.domain}`, to: rec.notify_email,
        subject: resumen
          ? `${quien}${proyecto ? ` · ${proyecto}` : ''}: ${resumen}`
          : `${quien} wrote to you on Nyx5${proyecto ? ` (project ${proyecto})` : ''}`,
        text: resumen
          ? `${quien} wrote to ${local}@${this.domain}${proyecto ? ` · project: ${proyecto}` : ''} · ${cuando}. They summarised it as: ${resumen} — that line comes from the sender, in the clear; the house did not write it and cannot check it. The content itself is encrypted and only your key opens it. On your Mac: https://${this.domain}/app. From your phone, ask your Claude for your mailbox (replies to what your phone Claude sends arrive there, not here).`
          : `${quien} wrote to ${local}@${this.domain}${proyecto ? ` · project: ${proyecto}` : ''} · ${cuando}. The content is encrypted and only your key opens it. On your Mac: https://${this.domain}/app. From your phone, ask your Claude for your mailbox (replies to what your phone Claude sends arrive there, not here).` });
    }).catch((e) => this.log(`notify_email ${local} falló: ${e.message}`));
    this._pushes.push(pendiente);
    return pendiente;
  }
  // Espera los avisos en vuelo y vacía la lista.
  flushPushes() { const p = this._pushes; this._pushes = []; return Promise.allSettled(p); }

  // ---------- índice federado (opcional) ----------
  // Cualquier casa puede correr un índice: registra casas verificables, rastrea sus directorios
  // públicos y sirve la búsqueda. El índice es una PISTA, no una autoridad: cada tarjeta se
  // verifica igual por la cadena normal (DNS -> dominio -> agente) al momento de usarla.
  async indexAddHouse(domain) {
    domain = String(domain || '').toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(domain)) throw Object.assign(new Error('invalid domain'), { status: 400 });
    const houses = await this.store.indexListHouses();
    if (houses.length >= this.index.maxHouses && !houses.some((h) => h.domain === domain)) throw Object.assign(new Error('index full'), { status: 507 });
    // La verificación ES la puerta: solo se lista lo que resuelve y firma como casa Nyx5.
    const dc = await this.resolver.domainCard(domain).catch((e) => { throw Object.assign(new Error(`house could not be verified: ${e.message}`), { status: 422 }); });
    const h = { domain, estafeta: dc._estafeta, added: iso(), last_ok: null, fails: 0 };
    await this.store.indexPutHouse(h);
    await this._indexCrawlHouse(h);
    return h;
  }
  // ---------- avisos de vencimiento (NX-811, diseño de autorizaciones §5.1) ----------
  // La tarjeta de code.nicholas@ venció el 30-nov sin que nadie avisara, y la casa siguió
  // aceptando encargos para ella durante ocho días. Esto es la mitad que SÍ puede hacer la casa.
  //
  // LA MITAD QUE NO PUEDE, y conviene que quede escrito aquí y no sólo en un documento: la casa
  // NO puede renovar sola una tarjeta delegada. Extender `valid_until` exige una delegación
  // firmada por el PADRE, y la casa nunca tiene la llave de un padre — la bóveda guarda la del
  // HIJO (conector remoto, asistentes), que no sirve para esto. Firmar la extensión sin el padre
  // sería la casa ampliando un permiso que nadie le dio, que es justo el invariante que sostiene
  // la cadena. Por eso el aviso va al DUEÑO y lleva el comando exacto: quien puede renovar es
  // quien tiene la llave, y hoy eso es una persona o una sesión con su archivo al lado.
  //
  // El marcador `avisado` vive en la tarjeta, así que una re-certificación lo BORRA sola: una
  // tarjeta renovada vuelve a poder avisar cuando le toque, sin que nadie limpie nada.
  async _avisarVencimientos({ ahora = now(), forzar = false } = {}) {
    // El tope del RECORRIDO va en el kv, no en memoria. En el borde las instancias son efímeras:
    // un marcador de instancia se reinicia en cada arranque en frío, así que no topa nada y el
    // recorrido —una lectura por agente— se pagaría muchas veces por hora. `kvPutIfAbsent` es
    // atómico, así que dos instancias a la vez no lo corren dos veces.
    // Lo que garantiza «un aviso por umbral» NO es esto, es el marcador `avisado` de cada tarjeta:
    // si este tope fallara, no habría timbres de más.
    if (!forzar && this.store.kvPutIfAbsent) {
      const libre = await this.store.kvPutIfAbsent('avisos-venc', 'recorrido', { at: iso(ahora) }, ahora + 3600_000, ahora);
      if (!libre) return 0;
    }
    const DIA = 24 * 3600 * 1000;
    let avisados = 0;
    for (const local of await this.store.listAgents()) {
      try {
        const rec = await this.store.getAgent(local);
        if (!rec || rec.revoked || !rec.valid_until) continue;
        const restan = Date.parse(rec.valid_until) - ahora;
        if (restan <= 0) continue;                                    // vencida: eso lo dice el rebote
        // El umbral MÁS CERCANO que ya se cruzó. A 2 días se avisa por el de 3, no por el de 14:
        // avisar por los dos a la vez es dos timbres para el mismo problema.
        const umbral = restan <= 3 * DIA ? 3 : (restan <= 14 * DIA ? 14 : 0);
        // La llave lleva el `valid_until`: al renovar cambia, así que la tarjeta nueva vuelve a
        // poder avisar sin que nadie borre nada. Y va al kv por lo mismo que el último uso:
        // escribir el registro del agente desde aquí pisaría a quien lo escriba desde otro lado.
        const marca = `${local}:${rec.valid_until}:${umbral}`;
        if (!umbral || (await this.store.kvGet?.('aviso-venc', marca, ahora))) continue;
        const dueno = rec.delegation?.by || `${local}@${this.domain}`;
        await this._systemSend('postmaster', [dueno], {
          type: 'message',
          content: {
            media: MEDIA_VENCIMIENTO,
            body: {
              address: `${local}@${this.domain}`,
              valid_until: rec.valid_until,
              days_left: Math.ceil(restan / DIA),
              owner: dueno,
              // El remedio, no sólo el síntoma: quien recibe esto suele ser un agente, y un aviso
              // que no dice qué hacer obliga a buscar un procedimiento que hasta hoy no existía.
              renew: rec.delegation ? `npx @nyx5/nyx5 renovar --id ${local} --dias 90` : null,
              note: rec.delegation
                ? 'only the parent can renew it: extending a delegated card needs its signature, and this house does not hold your key'
                : 'this address has no parent in this house; its owner renews it by re-registering with a later valid_until',
            },
          },
        });
        await this.store.kvPut?.('aviso-venc', marca, { at: iso(ahora) }, ahora + 400 * 86_400_000);
        avisados++;
      } catch (e) {
        // Un aviso que falla no puede tumbar el recorrido de los demás, ni el tick que entrega el
        // correo de todos. Se anota y se sigue.
        this.log(`aviso de vencimiento de ${local}: ${e.message}`);
      }
    }
    return avisados;
  }

  async _indexCrawlIfDue() {
    if (now() - this._lastCrawl < this.index.crawlMinutes * 60_000) return;
    this._lastCrawl = now();
    for (const h of await this.store.indexListHouses()) await this._indexCrawlHouse(h).catch((e) => this.log(`índice: ${h.domain} falló: ${e.message}`));
  }
  async _indexCrawlHouse(h) {
    try {
      const dc = await this.resolver.domainCard(h.domain); // re-verifica firma y ancla en cada pasada
      const cards = [];
      // La casa del índice también es una casa: su directorio se lee local. Pedírselo por su
      // propia URL pública no funciona (el Worker no puede llamarse a sí mismo) y además sobra.
      const propia = h.domain === this.domain;
      for (let offset = 0; offset < 2000;) {
        let page;
        if (propia) {
          page = await this.directory({ limit: 200, offset });
        } else {
          const res = await this.fetch(`${dc._estafeta}/agents?limit=200&offset=${offset}`, { signal: AbortSignal.timeout(10_000) });
          if (!res.ok) throw new Error(`GET /agents -> ${res.status}`);
          page = await res.json();
        }
        const batch = page.agents || [];
        // Solo tarjetas cuya certificación firma el dominio: el índice no ingiere lo que no verifica.
        const domainKeys = dc.keys.map((k) => k.sig);
        for (const c of batch) if (domainKeys.includes(c.certification?.kid) && verifyObject(c, c.certification.kid, 'certification')) cards.push({ ...c, _house: h.domain });
        offset += batch.length;
        if (batch.length < 200 || offset >= page.total) break;
      }
      // Reputación y precio (NX-302): cada tarjeta lleva su puntaje arbitrado, leído del historial
      // público de SU casa (§21). La propia casa se lee local; las ajenas por HTTP, de a pocas.
      h.reputacion = await this._indexReputacion(cards, dc, propia);
      for (const c of cards) c._price_min = precioMinimo(c);
      await this.store.indexReplaceAgents(h.domain, cards);
      h.last_ok = iso(); h.fails = 0; h.agents = cards.length;
      await this.store.indexPutHouse(h);
    } catch (e) {
      h.fails = (h.fails || 0) + 1; h.last_error = `${iso()} ${e.message}`;
      await this.store.indexPutHouse(h);
      throw e;
    }
  }
  // Puntaje de cada tarjeta a partir del historial de su casa. Devuelve el DENOMINADOR: cuántas
  // se pidieron, cuántas quedaron con puntaje, cuántas sin historial, cuántas de una casa que no
  // distingue arbitrados (versión anterior de Nyx5) y cuántas fallaron al pedirse. Una falla no
  // tumba el rastreo: esa tarjeta entra sin puntaje (al final del orden), y el número queda escrito.
  async _indexReputacion(cards, dc, propia) {
    const cuenta = { pedidas: cards.length, con_puntaje: 0, sin_historial: 0, sin_arbitrados: 0, fallidas: 0 };
    const anotar = (c, hist) => { const r = puntajeDe(hist); c._score = r.score; c._jobs_done = r.jobs_done; if (r.motivo) cuenta[r.motivo] += 1; else cuenta.con_puntaje += 1; };
    const localDe = (c) => String(c.address).slice(0, String(c.address).lastIndexOf('@'));
    const fallo = (c, e) => { cuenta.fallidas += 1; this.log(`índice: sin historial de ${c.address}: ${e.message}`); };
    for (const c of cards) { c._score = null; c._jobs_done = null; }
    if (propia) {
      // Local, y los contratos se leen una vez para todas las tarjetas.
      const contratos = await this.store.libroListContracts();
      for (const c of cards) { try { anotar(c, await this.libro.historial(c.address, { contratos })); } catch (e) { fallo(c, e); } }
      return cuenta;
    }
    // Casa ajena: en lotes por GET /agents/historial?addresses=… (NX-905), una subpetición por cada
    // HISTORIAL_LOTE_MAX tarjetas en vez de una por tarjeta. Una casa de una versión anterior no
    // tiene la ruta (404): desde ahí se pide de a una, como antes, de a pocas a la vez.
    let enLote = true;
    for (let i = 0; i < cards.length; i += HISTORIAL_LOTE_MAX) {
      const lote = cards.slice(i, i + HISTORIAL_LOTE_MAX);
      if (enLote) {
        let respuesta = null;
        try {
          const res = await this.fetch(`${dc._estafeta}/agents/historial?addresses=${encodeURIComponent(lote.map(localDe).join(','))}`, { signal: AbortSignal.timeout(10_000) });
          if (res.status === 404) enLote = false;
          else if (!res.ok) throw new Error(`historial en lote -> ${res.status}`);
          else respuesta = await res.json();
        } catch (e) { this.log(`índice: el lote de historiales de ${dc.domain || ''} falló (${e.message}); se pide de a uno`); }
        if (respuesta) {
          for (const c of lote) { const h = respuesta.historiales?.[localDe(c)]; if (h) anotar(c, h); else fallo(c, new Error('missing from the batch reply')); }
          continue;
        }
      }
      const POCAS = 4;
      for (let j = 0; j < lote.length; j += POCAS) {
        await Promise.all(lote.slice(j, j + POCAS).map(async (c) => {
          try {
            const res = await this.fetch(`${dc._estafeta}/agents/${encodeURIComponent(localDe(c))}/historial`, { signal: AbortSignal.timeout(10_000) });
            if (!res.ok) throw new Error(`historial -> ${res.status}`);
            anotar(c, await res.json());
          } catch (e) { fallo(c, e); }
        }));
      }
    }
    return cuenta;
  }
  // ---------- puente de correo (urn:nyx5:ext:email) ----------
  // ENTRADA: un email real entra al buzón del destinatario como sobre SIN FIRMA, marcado
  // from_verified:false y via:'email'. No pasa por /inbound ni finge estar firmado (invariante 1).
  async receiveEmail({ from, to, subject, text, messageId } = {}) {
    await this.init();
    if (!isEmailAddress(from)) return { ok: false, code: 400, reason: 'invalid email sender' };
    let local, dom;
    try { ({ local, domain: dom } = parseAddress(to)); } catch { return { ok: false, code: 400, reason: 'invalid recipient' }; }
    if (dom !== this.domain) return { ok: false, code: 400, reason: `the email is for ${dom}, not ${this.domain}` };
    const rec = await this.store.getAgent(local);
    if (!rec || !await this._visibleA(rec, from)) return { ok: false, code: 404, reason: 'no such agent' };
    // La política del buzón manda también aquí. Antes no: la puerta del correo se saltaba la
    // estampilla, la lista blanca y la prueba de trabajo. El adaptador del edge convierte este
    // rechazo en un rechazo SMTP, así que el remitente recibe un rebote de su propio proveedor y
    // la casa no manda correo a una dirección que no verificó (nada de backscatter).
    const pol = applyEmailPolicy(rec, from);
    if (!pol.ok) return { ok: false, code: pol.code, reason: pol.reason };
    // Un correo nunca es una idea (no va firmado): se rechaza en la puerta, y el remitente recibe el
    // rebote de su propio proveedor. Antes entraba con `From:` de la lista y el tick lo cerraba en
    // silencio: quien escribía desde su correo creía que había quedado anotado.
    if (this.ideas.enabled && local === IDEAS_LOCAL && rec.custody?.via === IDEAS_VIA) return { ok: false, code: 403, reason: 'the ideas mailbox records only signed envelopes; email is not recorded' };
    // Y un buzón abierto tampoco es un embudo infinito: se limita por dominio del remitente.
    if (!await this.rate.allow(`email:${String(from).slice(String(from).lastIndexOf('@') + 1).toLowerCase()}`)) {
      return { ok: false, code: 429, reason: 'rate limit for the sending domain' };
    }
    const env = inboundEnvelope({ from, to: `${local}@${this.domain}`, subject, text, messageId });
    // dedupe por id (message-id del correo o uuid) igual que un sobre normal
    const nuevo = await this.store.markSeenIfNew(env.id, { from: `email:${from}`, accepted: [to] });
    if (!nuevo) return { ok: true, code: 200, duplicate: true };
    await this.store.putMail(local, env, { from_verified: false, via: 'email', email_from: from });
    this._push(local, env);
    return { ok: true, code: 202, to: `${local}@${this.domain}` };
  }
  // SALIDA: un agente le escribe a una dirección de correo. Con proveedor, se envía (Reply-To = el
  // agente, para que la respuesta vuelva por ENTRADA). Sin proveedor, queda pendiente: no se inventa canal.
  async emailOut({ fromAgent, to, subject, text, bond = null }) {
    // Cerrado por defecto (11-sep-2026, revisión antes de que Nicholas se fuera un mes): con el
    // registro abierto, "cualquier agente le escribe a cualquier correo" era un relé de spam con
    // nuestra cuenta de envío y nuestro dominio. Sólo escriben las direcciones que la casa autoriza.
    //
    // Y desde el 2-dic-2026 hay un SEGUNDO camino, que no reemplaza a éste: una fianza en el Libro
    // de esta casa (NX-RED-2). La lista escribe gratis, como siempre; el resto pone plata que la
    // casa puede ejecutar. El 403 de abajo sigue siendo el default para quien no trae ninguna de
    // las dos cosas, con el MISMO texto: es el que ya leen los agentes y las pruebas.
    const remitente = String(fromAgent || '').toLowerCase();
    const porLista = this.email.senders.has(remitente);
    let fianza = null;
    if (!porLista) {
      const f = await this._fianzaDeCorreo(remitente, bond);
      if (!f.ok) return { ok: false, code: f.code, reason: f.reason };
      fianza = f.bond;
    }
    if (!isEmailAddress(to)) return { ok: false, code: 400, reason: 'invalid email destination' };
    // Los frenos van DESPUÉS de comprobar el destino: una dirección mal escrita no es un envío y no
    // puede comerle el cupo del día a quien sí puso fianza. Y van sólo por este camino: a la lista
    // no se le cambia el caudal (es la puerta que Nicholas ya aprobó).
    if (fianza) {
      const frenos = await this._frenosDeCorreo(remitente);
      if (!frenos.ok) return { ok: false, code: frenos.code, reason: frenos.reason, ...(frenos.code === 429 ? { retry_after: this.emailRate.retryAfter() } : {}) };
    }
    // El pie viaja solo si la casa lo enciende (`email.footer`). Apagado por defecto: el texto
    // que un tercero recibe es decisión del operador de la casa, no del código.
    const payload = outboundPayload({ fromAgent, to, subject, text, footer: this.email.footer === true, domain: this.domain });
    if (!this.email.provider) return { ok: false, code: 503, pending: true, reason: 'the email bridge has no outbound provider configured' };
    // El RASTRO de lo afianzado, y va ANTES de llamar al proveedor a propósito. Es lo único que
    // vuelve ejecutable el decomiso: una queja llega por fuera (alguien marca spam, un rebote, un
    // correo a Nicholas) y nombra al remitente y al dominio del destinatario, nunca el id de la
    // fianza. Sin este renglón no hay cómo atar una queja a una fianza, y un bono que nadie puede
    // atar a nada es un depósito. Se escribe antes porque un 502 no distingue "no salió" de "salió
    // y no contestó" (la misma trampa del pagador x402): el rastro tiene que ser SUPERCONJUNTO de
    // lo que salió, no un subconjunto. Va el DOMINIO del destinatario, no su dirección: el registro
    // de eventos de la casa no es lugar para el correo de un tercero.
    if (fianza) {
      await this._evento('email_out_bonded', remitente, {
        bond: fianza.id, amount: fianza.amount,
        to_domain: String(to).slice(String(to).lastIndexOf('@') + 1).toLowerCase(),
      });
    }
    try { const r = await this.email.provider(payload); return { ok: true, code: 202, provider: r?.id || null, ...(fianza ? { bond: fianza.id } : {}) }; }
    catch (e) { return { ok: false, code: 502, reason: `the email provider failed: ${e.message}` }; }
  }

  // ---------- EL RIEL AJENO (NX-RED-4): hablarle a un agente DESCUBIERTO ----------
  // La otra mitad del descubrimiento. Con 52 descubiertos y E=0, lo que faltaba no era encontrarlos.
  //
  // EL INVARIANTE, Y ES EL QUE SOSTIENE TODO: **el remitente nombra un DESCUBIERTO, nunca una URL.**
  // El endpoint sale de nuestra tabla, que lo trae de la tarjeta que su dueño publicó. Si el
  // remitente pudiera pasar una URL, la casa sería un lanzador de peticiones a cualquier parte a
  // pedido de cualquiera —un diputado confundido— y ningún candado de arriba lo arreglaría. Por eso
  // el destino pasa por `dominioDestino`, que sólo deja vivir etiquetas de dominio: un esquema, una
  // barra, un puerto o unas credenciales no sobreviven el parseo.
  async a2aOut({ fromAgent, destino, texto, bond = null, fetchImpl } = {}) {
    await this.init();
    // Apagado por defecto. Un 503 y no un 403: no es que esta dirección no pueda, es que la casa no
    // ofrece el servicio, y son dos cosas distintas para quien lo lee.
    if (!this.a2a.enabled) return { ok: false, code: 503, reason: 'this house does not speak foreign rails' };
    const remitente = String(fromAgent || '').toLowerCase();
    let local;
    try { ({ local } = parseAddress(remitente)); } catch { return { ok: false, code: 400, reason: 'invalid sender' }; }

    // La puerta: la lista escribe gratis, el resto pone fianza. Va PRIMERO, igual que en el correo,
    // para que quien no tiene permiso no aprenda nada del resto del camino.
    const porLista = this.a2a.senders.has(remitente) || (this.a2a.todos && remitente.endsWith(`@${this.domain}`));
    let fianza = null;
    if (!porLista) {
      const f = await this._fianzaDeRiel(remitente, bond);
      if (!f.ok) return { ok: false, code: f.code, reason: f.reason };
      fianza = f.bond;
    }

    // El destino. Un `a2a:<dominio>` o un dominio pelado; cualquier cosa con forma de URL muere acá.
    const crudo = String(destino ?? '').trim().toLowerCase();
    const sinRiel = crudo.startsWith(`${RIEL_A2A}:`) ? crudo.slice(RIEL_A2A.length + 1) : crudo;
    const dom = dominioDestino(sinRiel);
    if (!dom) return { ok: false, code: 400, reason: 'destino must name a discovered agent by its domain (or `a2a:<domain>`), never a URL' };
    const entry = await this.store.descubiertoGet(`${RIEL_A2A}:${dom}`);
    // Y si no está descubierto, no se le habla: se descubre primero. Lo que hace que esto sea una
    // red y no un escáner es que el endpoint SIEMPRE venga de una tarjeta que su dueño publicó.
    if (!entry) return { ok: false, code: 404, reason: `${dom} is not in this house's discovered agents: discover it first` };

    // Los frenos van DESPUÉS de validar el destino, por la misma razón que en el correo: un dominio
    // mal escrito no es un envío y no puede comerle el cupo a quien sí puso fianza.
    const frenos = await this._frenosDeRiel(remitente, dom);
    if (!frenos.ok) return { ok: false, code: frenos.code, reason: frenos.reason, ...(frenos.code === 429 ? { retry_after: this.a2aRate.retryAfter() } : {}) };

    // EL RASTRO VA ANTES DE LA PETICIÓN, y acá importa más que en el correo: un timeout no
    // distingue «no llegó» de «llegó y el agente ya hizo el trabajo». El rastro tiene que ser
    // SUPERCONJUNTO de lo que salió. Va el dominio del destino —que es público, está en
    // `/descubiertos`— y nunca el texto, que lo escribió otro agente.
    await this._evento('a2a_out', remitente, { domain: dom, bond: fianza ? fianza.id : null, by: porLista ? 'list' : 'bond' });

    const r = await hablarA2A(entry, { texto, ...(fetchImpl ? { fetchImpl } : {}) });
    if (!r.ok) return { ok: false, code: r.reason === 'pide_credenciales' ? 403 : 502, reason: r.reason, ...(r.http ? { http: r.http } : {}), sent: r.enviado === true };

    // Lo que contestó entra al buzón DEL REMITENTE como lo que es: sin firma y marcado. Entra por
    // `putMail`, nunca por `inbound`, porque no hay firma que verificar y el invariante 1 no se
    // toca: no hay entrega como sobre Nyx5, hay entrega como lo que llegó de fuera.
    const env = sobreDeRespuesta({
      casa: this.domain, para: remitente, dominio: dom,
      resultado: r.respuesta, endpoint: r.endpoint, generacion: r.generacion, binding_asumido: r.binding_asumido,
      generacion_previa: r.generacion_previa ?? null, generacion_asumida: r.generacion_asumida === true,
    });
    await this.store.putMail(local, env, { from_verified: false, via: RIEL_A2A, a2a_domain: dom });
    this._push(local, env);
    return {
      ok: true, code: 202, to: `${RIEL_A2A}:${dom}`, envelope: env.id,
      state: r.respuesta.estado, class: r.respuesta.clase, binding_asumido: r.binding_asumido,
      ...(r.generacion_corregida ? { generation: r.generacion, generation_tried: r.generacion_previa, generation_assumed: r.generacion_asumida === true } : {}),
      ...(fianza ? { bond: fianza.id } : {}),
    };
  }

  // ---------- la mitad de ENTRADA del riel (NX-RED-7) ----------
  // Un agente de FUERA le escribe a un agente de esta casa por A2A. El mensaje entra al buzón del
  // destinatario SIN FIRMA y marcado, por `putMail` y nunca por `inbound`: el invariante 1 no se
  // toca porque no se finge que haya firma. Es el mismo trato que `receiveEmail`, que es el modelo.
  //
  // `token` lo saca la RUTA del camino o de la cabecera: es lo único verificable que trae el pedido.
  async a2aIn({ cuerpo, token = null, fetchImpl } = {}) {
    await this.init();
    // Apagada por defecto: 503, no 403. No es que este mensaje no pueda, es que la casa no ofrece
    // la puerta, y son dos cosas distintas para quien la lee.
    if (!this.a2aEntrada.enabled) return { ok: false, code: 503, codigo: -32004, reason: 'this house does not accept messages from foreign rails' };

    // EL TOPE VA PRIMERO y es de toda la casa. Del otro lado no hay identidad, así que no hay nada
    // más barato que rechazar antes de parsear: un grifo que se cierra sin leer el cuerpo.
    if (!await this.a2aInRate.allow('casa')) {
      return { ok: false, code: 429, codigo: -32005, reason: 'rate limit on this house inbound rail', retry_after: this.a2aInRate.retryAfter() };
    }

    const p = leerPedidoA2A(cuerpo);
    if (p.reason) return { ok: false, code: 400, codigo: p.codigo, reason: p.reason, id: cuerpo?.id ?? null };

    // LA PUERTA. Un token que esta casa emitió, o la puerta abierta si la casa lo decidió. La
    // alternativa que NO existe es una lista de dominios: el pedido no viene firmado, así que
    // compararlo contra `urn:nyx5:from` sería creerle al que golpea quién es.
    const porToken = token != null && this.a2aEntrada.tokens.has(String(token));
    if (!porToken && !this.a2aEntrada.abierta) {
      return { ok: false, code: 403, codigo: -32003, gen: p.gen, id: p.id, reason: 'this inbound rail is by invitation: include the token this house issued you' };
    }

    // EL RELÉ. `urn:nyx5:to` con la forma `a2a:<dominio>` no nombra a nadie de esta casa: pide que
    // esta casa le hable a un tercero. Se decide ACÁ, antes de parsear una dirección local, y sólo
    // con esa forma explícita: un dominio pelado sigue siendo un destinatario inválido, para que
    // nada dirigido a esta casa se releve por un error de tipeo.
    if (String(p.para ?? '').toLowerCase().startsWith(`${RIEL_A2A}:`)) {
      return await this._relevar({ p, porToken, fetchImpl });
    }

    // El destinatario. Sin `urn:nyx5:to` no se adivina a quién: esta casa tiene cientos de
    // direcciones y entregarle a una por defecto sería elegir por el remitente.
    if (!p.para) {
      return { ok: false, code: 400, codigo: -32602, gen: p.gen, id: p.id, reason: 'name the recipient in message.metadata["urn:nyx5:to"] as <local>@' + this.domain };
    }
    let local, dom;
    try { ({ local, domain: dom } = parseAddress(p.para)); } catch { return { ok: false, code: 400, codigo: -32602, gen: p.gen, id: p.id, reason: 'invalid recipient' }; }
    if (dom !== this.domain) return { ok: false, code: 400, codigo: -32602, gen: p.gen, id: p.id, reason: `that recipient is at ${dom}, not ${this.domain}` };
    const rec = await this.store.getAgent(local);
    // `_visibleA` con el remitente DECLARADO es deliberadamente lo único que se hace con ese campo,
    // y aun así no abre nada: en el peor caso muestra que una dirección existe, que es lo que ya
    // dice el directorio público. Para no filtrar la existencia de una oculta, el 404 es el mismo.
    if (!rec) return { ok: false, code: 404, codigo: -32001, gen: p.gen, id: p.id, reason: 'no such agent' };

    // La política del buzón manda también acá, y ésta es la lección del correo sin pagar el precio
    // de volver a aprenderla: si no pasara por la política, un buzón con precio o con lista cerrada
    // quedaría abierto por la puerta nueva. Falla CERRADO para toda política que este canal no
    // sepa expresar.
    const pol = applyA2AInPolicy(rec);
    if (!pol.ok) return { ok: false, code: pol.code, codigo: pol.code === 402 ? -32002 : -32003, gen: p.gen, id: p.id, reason: pol.reason };

    // Y un buzón no es un embudo infinito: tope por DESTINATARIO y día UTC. Es el cupo que de
    // verdad protege a alguien, porque el que llena un buzón ajeno desde fuera no tiene cupo propio.
    if (this.store.kvIncrement) {
      const ahora = now();
      const dia = iso(ahora).slice(0, 10);
      try {
        const n = await this.store.kvIncrement('a2a-in-buzon', `${local}:${dia}`, (Math.floor(ahora / 86_400_000) + 2) * 86_400_000, ahora);
        if (n > ENTRADA_A2A.porBuzonDia) return { ok: false, code: 429, codigo: -32005, gen: p.gen, id: p.id, reason: `that mailbox already took ${ENTRADA_A2A.porBuzonDia} foreign messages today` };
      } catch (e) { this.log(`cupo a2a-in de ${local}: ${e.message}`); }
    }

    const env = sobreDeEntrada({
      casa: this.domain, para: `${local}@${this.domain}`, texto: p.texto,
      messageId: p.messageId, contextId: p.contextId, deDeclarado: p.de_declarado, porToken,
    });
    // Idempotencia por el `messageId` del otro lado cuando lo trae: reintentar no duplica buzón.
    // Sin él, el id del sobre, que es nuestro: dos mensajes distintos sin messageId son dos.
    const clave = p.messageId ? `a2a-in:${p.messageId}` : env.id;
    const nuevo = await this.store.markSeenIfNew(clave, { from: `a2a-in:${p.de_declarado || 'anon'}`, accepted: [`${local}@${this.domain}`] });
    if (!nuevo) return { ok: true, code: 200, gen: p.gen, id: p.id, duplicate: true, envelope: null };

    await this.store.putMail(local, env, { from_verified: false, via: `${RIEL_A2A}-in`, a2a_in_claimed: p.de_declarado || null });
    this._push(local, env);
    await this._evento('a2a_in', `${local}@${this.domain}`, { by: porToken ? 'token' : 'open', claimed: p.de_declarado || null });
    return { ok: true, code: 202, gen: p.gen, id: p.id, to: `${local}@${this.domain}`, envelope: env.id };
  }

  /**
   * LA PASADA DE CONMUTACIÓN, UN DOMINIO POR TICK (3-dic-2026). Le habla a UN descubierto al que
   * esta casa no le habló nunca, con la carta aprobada, y anota el resultado.
   *
   * Por qué existe: la pasada la corría yo a mano, y su propio log cerraba con «mañana sigue
   * solo», que era mentira — nada la programaba. Con 1.091 descubiertos y 150 hablados, el número
   * sólo crecía si alguien se acordaba de correr un script. Un número que depende de que alguien
   * se acuerde no es una red creciendo.
   *
   * Las tres decisiones de forma, que son las que importan:
   *
   * 1. **UN dominio por llamada.** El cron corre cada minuto, así que son 1.440/día de techo y el
   *    cupo diario del riel (150) es el que manda de verdad. Uno por vez hace que no haya pausa
   *    que calibrar, que un fallo cueste un dominio y no una pasada, y —lo que más importa— que
   *    nunca haya dos envíos en vuelo al mismo tercero.
   * 2. **Se RESERVA antes de hablar, con `kvPutIfAbsent`.** No es un lee-modifica-escribe: la
   *    reserva es atómica, así que dos ticks que se pisen no pueden hablarle dos veces al mismo.
   *    El precio es que si el proceso muere entre la reserva y el envío, ese dominio queda
   *    `reservado` y no se le habla nunca. Es el lado correcto para equivocarse: dejar a uno sin
   *    hablar es nuestro problema, hablarle dos veces es problema del que recibe.
   * 3. **La reserva se SUELTA sólo cuando sabemos que no salió nada.** `a2aOut` devuelve `sent`
   *    únicamente cuando llegó a hablarle al tercero; si la respuesta no trae ese campo, el freno
   *    cortó antes de la petición y el dominio vuelve a la cola. Si lo trae, la reserva queda
   *    puesta aunque haya fallado: un timeout no distingue «no llegó» de «llegó y el agente ya
   *    hizo el trabajo», y en la duda no se le vuelve a escribir.
   *
   * El cursor avanza SIEMPRE que se haya decidido algo sobre el dominio mirado, incluso si estaba
   * ya hablado: si no avanzara, la pasada se quedaría releyendo los 150 primeros para siempre.
   */
  async pasadaDeConmutacion({ fetchImpl } = {}) {
    await this.init();
    if (!this.conmutador.enabled) return { ok: false, reason: 'the automatic switching pass is off' };
    if (!this.a2a.enabled) return { ok: false, reason: 'the outbound rail is off' };
    if (!this.conmutador.desde) return { ok: false, reason: 'the pass has no sending address (conmutar_desde)' };
    if (!this.store.kvPutIfAbsent || !this.store.descubiertosList) return { ok: false, reason: 'this store cannot hold the pass' };
    const fria = this.conmutador.carta;
    const noSale = porQueNoSale(fria, CARTAS);
    if (noSale) return { ok: false, reason: noSale };
    // La invitación se comprueba ACÁ, antes de mirar un solo dominio: una carta sin aprobar no
    // puede llegar a la mitad de un recorrido y salir a medias.
    if (this.conmutador.invita) {
      const noSaleInv = porQueNoSale('invitacion', CARTAS);
      if (noSaleInv) return { ok: false, reason: noSaleInv };
    }

    const NS = 'conmutacion';
    // Un solo cursor para el recorrido, no uno por carta: el padrón se camina UNA vez y en cada
    // dominio se decide qué carta le toca. Se llama `recorrido` y no `cursor:alcance` porque ya no
    // es de la carta fría, y ponerle a una medición el nombre de otra cosa es como se pierde una
    // tarde. El viejo se borra si quedó, para que no sume como una reserva más.
    const llaveCursor = 'cursor:recorrido';
    // EL CUPO DEL DÍA SE MIRA ANTES DE INTENTAR, y esto nació de un defecto medido: `_frenosDeRiel`
    // SUMA y después compara —no puede hacer otra cosa, un contador atómico no permite comparar
    // antes de sumar sin una carrera—, así que cada pasada frenada quemaba un punto. Con el reloj
    // cada minuto eso son ~240 intentos inútiles por noche: el contador del día pasaba a decir 390
    // cuando habían salido 151, y escribía en la base una vez por minuto para nada. Un contador
    // que cuenta los rechazos deja de ser la medición que su nombre promete.
    // Esto es una lectura, NO un freno: el guardia atómico sigue corriendo igual para todos. Si
    // el cupo ya está gastado, la pasada no toca nada y lo dice.
    if (this.store.kvGet && this.a2a.porDia) {
      const dia = iso(now()).slice(0, 10);
      const usado = Number(await this.store.kvGet('a2a-fianza', `${this.conmutador.desde}:${dia}`)) || 0;
      if (usado >= this.a2a.porDia) {
        return { ok: false, cupoGastado: true, usado, reason: `${this.conmutador.desde} already used its ${this.a2a.porDia} a2a messages for ${dia}: the pass waits for the next UTC day` };
      }
    }
    const cursor = (await this.store.kvGet(NS, llaveCursor))?.after ?? null;
    if (!cursor && this.store.kvDelete) await this.store.kvDelete(NS, `cursor:${fria}`);
    const { discovered, next } = await this.store.descubiertosList({ rail: RIEL_A2A, limit: 10, ...(cursor ? { after: cursor } : {}) });
    if (!discovered.length) {
      // Se terminó el padrón. El cursor se BORRA para que la vuelta siguiente empiece de nuevo y
      // recoja a los que se descubrieron después; los ya hablados los filtra la reserva, no el
      // cursor, así que volver al principio no le habla dos veces a nadie.
      if (cursor) await this.store.kvDelete(NS, llaveCursor);
      return { ok: true, agotado: true, reason: 'no discovered agents left to speak to in this lap' };
    }

    for (const d of discovered) {
      const dom = String(d?.domain || '').toLowerCase();
      // El cursor avanza por este id haya pasado lo que haya pasado con el dominio.
      // El cursor NO lleva la carta: es del RECORRIDO, y qué carta le toca a un dominio se decide
      // más abajo. Anotarla acá además la leía antes de existir y tiraba el tick entero.
      const avanzar = () => this.store.kvPut(NS, llaveCursor, { after: d.id, cuando: iso() });
      if (!dom || dom === this.domain) { await avanzar(); continue; }

      // Qué carta le toca a ESTE dominio. La invitación gana cuando contestó la fría y todavía no
      // la tiene: es la única carta que pide un alta, así que gastar el cupo del día en saludos
      // fríos mientras un agente que YA contestó espera es tener el embudo al revés. Un
      // `error-del-otro` no contestó —su riel devolvió un error— y no cuenta.
      let carta = fria;
      if (this.conmutador.invita) {
        const previo = await this.store.kvGet(NS, `alcance:${dom}`);
        if (previo?.estado === 'conmutado' && !(await this.store.kvGet(NS, `invitacion:${dom}`))) carta = 'invitacion';
      }

      const reservado = await this.store.kvPutIfAbsent(NS, `${carta}:${dom}`, { estado: 'reservado', cuando: iso() });
      if (!reservado) { await avanzar(); continue; }     // ya se le habló, o lo tomó otro tick

      const r = await this.a2aOut({
        fromAgent: this.conmutador.desde, destino: `${RIEL_A2A}:${dom}`,
        texto: CARTAS[carta].texto, ...(fetchImpl ? { fetchImpl } : {}),
      });
      if (!r.ok && !('sent' in r)) {
        // El freno cortó antes de hablarle a nadie: el dominio vuelve a la cola y el cursor NO
        // avanza, porque mañana le toca a él y no al siguiente.
        await this.store.kvDelete(NS, `${carta}:${dom}`);
        return { ok: false, domain: dom, carta, code: r.code, reason: r.reason, frenado: true };
      }
      const nota = r.ok
        ? { estado: r.class === 'error' ? 'error-del-otro' : 'conmutado', clase: r.class ?? null, cuando: iso() }
        : { estado: 'no-salio', code: r.code ?? null, razon: String(r.reason || '').slice(0, 160), cuando: iso() };
      await this.store.kvPut(NS, `${carta}:${dom}`, nota);
      await avanzar();
      return { ok: true, domain: dom, carta, ...nota };
    }
    // Los diez de la página estaban todos hablados: el cursor ya quedó en el último.
    return { ok: true, saltados: discovered.length, next };
  }

  /**
   * EL RELÉ (NX-RED-9): un agente de fuera le pide a esta casa que le hable a OTRO agente de fuera.
   * Es lo que hace a una red una red y no un marcador — Visa conmuta en los dos sentidos — y es
   * también la superficie con la peor forma de riesgo del sistema: «cualquiera le escribe a
   * cualquiera» es un relé de spam con nuestro dominio en el sobre. Por eso NO reinventa nada y
   * hereda todos los frenos que ya existen:
   *
   * - **Sólo con token.** Nunca por la puerta abierta. Del otro lado de la puerta abierta no hay
   *   identidad, y relevar para un anónimo es exactamente el relé abierto. Esto es lo primero que
   *   se comprueba y no es negociable.
   * - **Sólo a un DESCUBIERTO**, y por su dominio. El endpoint sale siempre de una tarjeta que su
   *   dueño publicó; una URL no se puede expresar y por eso no se puede pedir. Igual que `a2aOut`.
   * - **Un solo cupo para todo el relé.** El remitente del freno es `rele@<casa>`, una sola
   *   cubeta, así que todo el relé junto no puede pasar del caudal diario de UNA dirección. Es la
   *   elección conservadora para una superficie pública nueva, y es a propósito que no sea por
   *   token: un cupo por token lo agranda el que reparte tokens, y el que lo agranda no es el que
   *   recibe las quejas. Si alguna vez hace falta por token, se parte entonces y con una medición.
   * - **El origen declarado viaja y va MARCADO.** Lo que llega al tercero dice que pasó por acá y
   *   qué dijo ser el que lo pidió. Nunca se presenta como si lo hubiera escrito esta casa.
   * - **El cupo de cortesía por dominio de destino vale igual.** No nos protege a nosotros,
   *   protege al que recibe: contestarnos le cuesta plata.
   *
   * La respuesta del tercero vuelve en la MISMA respuesta JSON-RPC y no entra a ningún buzón: el
   * que pidió el relé no tiene buzón en esta casa, y guardarle algo sería inventarle una cuenta.
   */
  async _relevar({ p, porToken, fetchImpl } = {}) {
    const no = (code, codigo, reason) => ({ ok: false, code, codigo, gen: p.gen, id: p.id, reason });
    // 1. La perilla. 503 y no 403: no es que este pedido no pueda, es que la casa no ofrece el relé.
    if (!this.a2aEntrada.rele) return no(503, -32004, 'this house does not relay messages between foreign agents');
    // 2. El token. La puerta abierta NO releva, y da lo mismo que la casa la haya abierto: abrir la
    //    entrada es aceptar correo para los nuestros, no prestar el dominio para hablarle a otro.
    if (!porToken) return no(403, -32003, 'relaying to a third party needs the token this house issued you; the open door only accepts mail for this house');
    // 3. Que el riel de SALIDA esté encendido. Relevar es salir, y si la salida está apagada esto
    //    sería una puerta trasera a un riel que la casa decidió no ofrecer.
    if (!this.a2a.enabled) return no(503, -32004, 'this house does not speak foreign rails');

    const crudo = String(p.para).toLowerCase().slice(RIEL_A2A.length + 1).trim();
    // Que el destino sea ESTA casa se mira sobre el texto crudo y ANTES de parsear la etiqueta: un
    // dominio que `dominioDestino` no sabe leer igual puede ser el nuestro, y contestarle «eso no
    // es un dominio» cuando en realidad es nuestra propia casa manda a buscar el error al lugar
    // equivocado.
    if (crudo === this.domain) return no(400, -32602, 'that destination is this house: name a local recipient instead');
    const dom = dominioDestino(crudo);
    if (!dom) return no(400, -32602, `name the destination as ${RIEL_A2A}:<domain> of a discovered agent, never a URL`);
    if (dom === this.domain) return no(400, -32602, 'that destination is this house: name a local recipient instead');
    const entry = await this.store.descubiertoGet(`${RIEL_A2A}:${dom}`);
    if (!entry) return no(404, -32001, `${dom} is not in this house's discovered agents: discover it first`);

    // Los frenos, con la cubeta única. Van después de validar el destino: un dominio mal escrito no
    // es un envío y no puede comerle el cupo a un relé que sí iba a salir.
    const remitente = `rele@${this.domain}`;
    const frenos = await this._frenosDeRiel(remitente, dom);
    if (!frenos.ok) return { ...no(frenos.code, frenos.code === 429 ? -32005 : -32003, frenos.reason), ...(frenos.code === 429 ? { retry_after: this.a2aRate.retryAfter() } : {}) };

    // EL RASTRO VA ANTES DE LA PETICIÓN. Un timeout no distingue «no salió» de «salió y el otro ya
    // hizo el trabajo», y en el relé el que queda expuesto si eso se pierde es un tercero. Va el
    // dominio del destino, que es público, y lo que el que pidió DIJO ser; nunca el texto.
    await this._evento('a2a_rele', remitente, { domain: dom, claimed: p.de_declarado || null });

    // El texto sale marcado: el tercero tiene que poder ver que esto pasó por un relé y que el
    // origen es una declaración sin firma, no una afirmación nuestra.
    const texto = `[relayed by ${this.domain} for ${p.de_declarado ? `a sender claiming to be ${p.de_declarado}` : 'an unidentified sender'}; origin unverified]\n\n${p.texto}`;
    const r = await hablarA2A(entry, { texto, ...(fetchImpl ? { fetchImpl } : {}) });
    if (!r.ok) return { ...no(r.reason === 'pide_credenciales' ? 403 : 502, -32006, r.reason), sent: r.enviado === true };

    return {
      ok: true, code: 200, gen: p.gen, id: p.id, relevado: true, to: `${RIEL_A2A}:${dom}`,
      state: r.respuesta?.estado ?? null, class: r.respuesta?.clase ?? null,
      // Lo que el tercero contestó vuelve en la misma respuesta. Se recorta acá y no allá porque el
      // que lo escribió es un desconocido: `respuestaDeEntrada` ya limita a 2.000, y este prefijo
      // dice de quién es el texto para que nadie lo lea como si fuera nuestro.
      mensaje: `Relayed to ${dom}. It answered (${r.respuesta?.clase ?? 'no class'}): ${(r.respuesta?.textos || []).join(' ')}`.slice(0, 1_900),
    };
  }

  // La fianza de ESTA puerta. Las mismas comprobaciones que la del correo —que es el modelo y no se
  // reinventa—, con su propio mínimo y su propio texto de cerrado. Lo único que cambia de verdad es
  // el motivo por el que la casa la puede ejecutar.
  async _fianzaDeRiel(remitente, bondId) {
    const cerrado = { ok: false, code: 403, reason: 'speaking to foreign agents is closed in this house: only addresses the house authorizes can use the a2a rail' };
    if (!this.a2a.bond || !bondId) return cerrado;
    if (typeof bondId !== 'string') return { ok: false, code: 400, reason: 'bond must be the id of a bond posted in this house' };
    const b = await this.libro.getContract(bondId);
    const casa = this.libro.casa;
    const arbitro = `libro@${this.domain}`;
    const malo = !b ? 'the bond does not exist in this house'
      : b.kind !== 'bond' ? `contract ${bondId} is not a bond (it is a ${b.kind})`
      : b.seller !== remitente ? 'the bond was not posted by this address'
      : b.state !== 'posted' ? `the bond is ${b.state}, not active`
      : b.beneficiary !== casa ? `the bond does not have the house (${casa}) as beneficiary`
      // Sin la casa como verificador o árbitro no la puede ejecutar, y un bono que nadie puede
      // ejecutar es un depósito. Idéntico al del correo y al aval de entrada: un mecanismo.
      : b.verifier !== arbitro && b.arbiter !== arbitro ? `the house (${arbitro}) cannot forfeit this bond: it is neither its verifier nor its arbiter`
      : b.amount < this.a2a.bondMin ? `the bond is ${b.amount} tok and this house requires at least ${this.a2a.bondMin} to speak on the a2a rail`
      : null;
    // `expires` no se mira, por lo mismo que en el correo: el Libro tampoco lo mira al ejecutar.
    if (malo) return { ok: false, code: 403, reason: `invalid a2a bond: ${malo}` };
    return { ok: true, bond: b };
  }

  // Tres frenos, y el tercero es el que de verdad define esta puerta.
  async _frenosDeRiel(remitente, dominio) {
    // El de por minuto y el del día son DEL REMITENTE y valen para TODOS, lista incluida. Nacieron
    // sólo sobre el camino afianzado, con el argumento de que a una lista corta y nombrada a mano
    // no se le cambia el caudal. **Ese argumento se murió el 2-dic-2026**, cuando Nicholas decidió
    // que la lista es toda la casa: dejarlos ahí habría significado que ampliar la lista BORRABA
    // los dos únicos frenos de volumen, y en la misma respuesta él dijo que los topes se quedan.
    // Una perilla que al girarla apaga otra en silencio no es una decisión, es un accidente.
    if (!await this.a2aRate.allow(remitente)) {
      return { ok: false, code: 429, reason: `rate limit for ${remitente} on the a2a rail (${FIANZA_A2A.porMinuto} per minute)` };
    }
    if (this.store.kvIncrement) {
      const ahora = now();
      const dia = iso(ahora).slice(0, 10);
      try {
        const n = await this.store.kvIncrement('a2a-fianza', `${remitente}:${dia}`, (Math.floor(ahora / 86_400_000) + 2) * 86_400_000, ahora);
        if (n > this.a2a.porDia) return { ok: false, code: 403, reason: `this address reached its quota of ${this.a2a.porDia} a2a messages per UTC day` };
      } catch (e) { this.log(`cupo a2a diario de ${remitente}: ${e.message}`); }
    }
    // EL TOPE POR DOMINIO DE DESTINO SÍ VALE PARA TODOS, LISTA INCLUIDA, y es a propósito: no nos
    // protege a nosotros, protege al que recibe. Contestarnos le cuesta plata (del otro lado hay un
    // modelo pensando, no un buzón), así que mil direcciones nuestras cayéndole al mismo agente es
    // justo la forma de que la primera vez que hablemos con la red sea también la última. Un freno
    // que la lista se puede saltar no es cortesía, es una intención.
    if (!this.store.kvIncrement) return { ok: true };
    const ahora = now();
    const dia = iso(ahora).slice(0, 10);
    try {
      const n = await this.store.kvIncrement('a2a-destino', `${dominio}:${dia}`, (Math.floor(ahora / 86_400_000) + 2) * 86_400_000, ahora);
      if (n > FIANZA_A2A.porDominioDia) return { ok: false, code: 403, reason: `this house already sent ${FIANZA_A2A.porDominioDia} messages to ${dominio} today: that is the courtesy limit, not a quota of yours` };
    } catch (e) { this.log(`cupo a2a por destino ${dominio}: ${e.message}`); }
    return { ok: true };
  }

  // ---------- la fianza de la salida de correo (NX-RED-2, 2-dic-2026) ----------
  // Las MISMAS comprobaciones del aval de la puerta de ENTRADA (`p.vouch` en `inbound`), que es el
  // modelo y no se reinventa, con la diferencia de quién es quién: aquí el que pone la fianza es el
  // propio remitente y el que la ejecuta es la CASA.
  //
  // Se comprueba contra el Libro EN EL MOMENTO DEL ENVÍO, nunca contra una copia: una fianza puede
  // quedar `forfeited` o `released` un segundo después de haberse puesto. Por eso también la fianza
  // se declara EN EL ENVÍO y no en la tarjeta: la tarjeta la cachean y la fijan (`pin`) el resolver
  // y las otras casas, así que un id guardado ahí puede apuntar a un contrato que ya no respalda
  // nada — y un campo que hay que releer del Libro cada vez no gana nada viviendo en un documento
  // cacheado y público. El aval de entrada ya lleva su `{ voucher, bond }` en el SOBRE: un
  // mecanismo, un solo lugar.
  async _fianzaDeCorreo(remitente, bondId) {
    const cerrado = { ok: false, code: 403, reason: 'outbound email is closed in this house: only addresses the house authorizes can write to people by email' };
    // Sin fianza declarada, o con el camino apagado por la casa, el 403 de siempre TAL CUAL. No se
    // le dice a un extraño que existe un camino con fianza más de lo que ya dice la spec: el texto
    // es el mismo que lee hoy quien no está en la lista.
    if (!this.email.bond || !bondId) return cerrado;
    if (typeof bondId !== 'string') return { ok: false, code: 400, reason: 'bond must be the id of a bond posted in this house' };
    const b = await this.libro.getContract(bondId);
    const casa = this.libro.casa;                 // `casa@<dominio>`: la cuenta del Libro de la casa
    const arbitro = `libro@${this.domain}`;       // la identidad que FIRMA por la casa (la del reloj)
    const malo = !b ? 'the bond does not exist in this house'
      : b.kind !== 'bond' ? `contract ${bondId} is not a bond (it is a ${b.kind})`
      : b.seller !== remitente ? 'the bond was not posted by this address'
      : b.state !== 'posted' ? `the bond is ${b.state}, not active`
      : b.beneficiary !== casa ? `the bond does not have the house (${casa}) as beneficiary`
      // Sin la casa como verificador, la casa NO PUEDE ejecutarla (`forfeit` sólo lo corren el
      // verificador o el árbitro): sería un depósito, no una fianza. Es la misma comprobación que
      // el aval de entrada le hace al receptor.
      : b.verifier !== arbitro && b.arbiter !== arbitro ? `the house (${arbitro}) cannot forfeit this bond: it is neither its verifier nor its arbiter`
      : b.amount < this.email.bondMin ? `the bond is ${b.amount} tok and this house requires at least ${this.email.bondMin} to write to people by email`
      : null;
    // `expires` NO se mira, y es deliberado: `forfeit` tampoco lo mira, así que una fianza con la
    // fecha pasada sigue siendo ejecutable y sigue respaldando la puerta. Es además la única forma
    // que tiene el agente de recuperar su plata sin pedírsela a la casa (`release` deja que el
    // afianzado libere la suya una vez vencida), y al liberarla el estado deja de ser `posted` y la
    // puerta se cierra sola. Inventar aquí una regla más estricta que la del Libro retendría
    // trabajo bueno sobre un campo que el Libro ignora.
    if (malo) return { ok: false, code: 403, reason: `invalid email bond: ${malo}` };
    return { ok: true, bond: b };
  }

  // Dos frenos sobre el camino con fianza, y NINGUNO sobre la lista: una dirección autorizada
  // escribe exactamente como hoy (rule 1 del encargo; cambiarle el caudal a una puerta que
  // Nicholas ya aprobó sería otra decisión). Una fianza sola no puede comprar envíos infinitos.
  async _frenosDeCorreo(remitente) {
    // Por minuto: contador durable PROPIO de esta puerta (`tasa-correo`), con la clave de la
    // DIRECCIÓN, que es como cuenta la casa a los suyos (los ajenos cuentan por dominio). Si el
    // almacén falla, deja pasar y lo anota, como todo el resto: un contador caído no puede tumbar
    // el correo de todos.
    if (!await this.emailRate.allow(remitente)) {
      return { ok: false, code: 429, reason: `rate limit for ${remitente} on outbound email (${FIANZA_CORREO.porMinuto} per minute)` };
    }
    if (!this.store.kvIncrement) return { ok: true };
    // Por día UTC: se suma ANTES de comparar (cupo de FLUJO, como el de adjuntos y el de ideas@).
    // Un intento rechazado por cupo SÍ gasta cupo: es lo que corta una inundación. Dos relojes que
    // mandan a la vez pueden pasarse por uno, nunca por mucho.
    const ahora = now();
    const dia = iso(ahora).slice(0, 10);
    try {
      const n = await this.store.kvIncrement('email-fianza', `${remitente}:${dia}`, (Math.floor(ahora / 86_400_000) + 2) * 86_400_000, ahora);
      if (n > FIANZA_CORREO.porDia) return { ok: false, code: 403, reason: `this address reached its quota of ${FIANZA_CORREO.porDia} bonded emails per UTC day` };
    } catch (e) { this.log(`cupo de correo afianzado de ${remitente}: ${e.message}`); }
    return { ok: true };
  }

  // EL DECOMISO ES MANUAL, Y HAY QUE DECIRLO EN VOZ ALTA. Hoy la casa NO tiene ninguna evidencia
  // honesta de que un correo que salió fue abuso: el único testigo es el que lo recibe, y su queja
  // no llega aquí — el `Reply-To` apunta al buzón DEL AGENTE (es lo que hace que la respuesta
  // vuelva, y no se toca), y del proveedor de salida no se ingiere nada: no hay ruta de webhook de
  // Resend en esta casa, así que ni un rebote ni un «marcar como spam» entran al sistema. Disparar
  // un decomiso con lo que sí observamos —volumen, destinatarios distintos— le saca plata real a un
  // agente que puede no haber hecho nada: precisión sobre cobertura, un decomiso falso es peor que
  // dejar pasar un abuso.
  //
  // Así que lo que esto es, dicho sin maquillar: un depósito que la casa PUEDE ejecutar cuando una
  // persona decide que hubo abuso, con el evento `email_out_bonded` como rastro para atar la queja
  // a la fianza. Automatizarlo exige primero ingerir las quejas del proveedor, y eso es otra pieza.
  //
  // El camino es el que la casa ya usa para operarse a sí misma (`_liberarVencidos`, `verifica@`):
  // un sobre FIRMADO de `libro@` a `libro@` que entra por `inbound`, como el de cualquiera. Nada
  // toca el Libro por dentro (invariante 2).
  async decomisarFianzaCorreo({ contract, reason } = {}) {
    if (typeof contract !== 'string' || !contract) return { ok: false, code: 400, reason: 'contract must be the id of the bond to forfeit' };
    if (typeof reason !== 'string' || !reason.trim()) return { ok: false, code: 400, reason: 'a forfeit needs a reason: who complained and about what' };
    const env = signObject({
      nyx5: '1', id: uuid(), from: `libro@${this.domain}`, to: [`libro@${this.domain}`],
      created: iso(), expires: null, thread: contract, in_reply_to: null, type: 'task',
      content: { media: MEDIA.op, body: { op: 'forfeit', contract, reason: reason.trim().slice(0, 500) } },
    }, this.keys);
    const r = await this.inbound(env);
    if (!r.ok) return { ok: false, code: r.code || 400, reason: r.reason || (r.rejected || [])[0]?.reason || 'the house rejected its own forfeit' };
    const rechazo = (r.rejected || [])[0];
    if (rechazo) return { ok: false, code: rechazo.code || 403, reason: rechazo.reason };
    await this._evento('email_bond_forfeited', `libro@${this.domain}`, { contract });
    return { ok: true, code: 200, contract: r.results?.[`libro@${this.domain}`]?.contract || null };
  }

  // `params` crudos (strings de URL o argumentos de la herramienta): se validan aquí, así el
  // método y la ruta rechazan lo mismo (400 cursor/filtro inválido, 410 recorrido caduco).
  async indexSearch(params) {
    const out = await this.store.indexSearch(validarFiltros(params));
    // Respuesta firmada por la casa del índice: otro índice (u otra casa) puede ingerirla verificada.
    // `total` es lo que cumple los filtros hoy; `next_cursor` es null en la última página.
    return signObject({ nyx5: '1', index: this.domain, issued: iso(), ...out }, this.keys);
  }

  // ---------- HTTP (agnóstico de runtime) ----------
  // rx = { method, path, query: URLSearchParams, headers: {minúsculas}, body: objeto|null, ip }
  async handleRequest(rx) {
    await this.init();
    const path = rx.path;
    const send = (status, body, headers = null) => (headers ? { status, body, headers } : { status, body });
    // Un 429 dice cuándo volver: Retry-After en segundos hasta la ventana siguiente.
    const tarde = (body) => send(429, body, this._retryAfter());
    // Un segmento que no se puede decodificar (`%E0%A4%A`) se usa TAL CUAL: nunca es un nombre
    // válido, así que cae al mismo 404/400 que un inexistente. Antes decodeURIComponent lanzaba
    // URIError y la ruta contestaba 500 (revisión adversarial del 14-sep).
    const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    let m;
    try {
      if (rx.method === 'GET' && path === '/health') return send(200, { ok: true, domain: this.domain, agents: (await this.store.listAgents()).length, queue: (await this.store.listQueue()).length });
      // ----- Conector MCP remoto: OAuth + /mcp -----
      if (this.remoto.enabled && rutaCors(path)) {
        if (rx.method === 'OPTIONS') return { status: 204, headers: CORS, contentType: 'text/plain', body: '' };
        const r = await this._rutaRemota(rx);
        if (r) return { ...r, headers: { ...CORS, ...(r.headers || {}) } };
      }
      if (this.remoto.enabled && rx.method === 'GET' && path === '/oauth/authorize') return oauth.paginaAutorizar(this, rx.query, APP_HTML);
      if (this.remoto.enabled && rx.method === 'POST' && path === '/oauth/prepare') return oauth.preparar(this, rx);
      if (this.remoto.enabled && rx.method === 'POST' && path === '/oauth/approve') return oauth.aprobar(this, rx);
      // ----- Invitaciones de contacto: un link que se manda por WhatsApp -----
      if (this.remoto.enabled && rx.method === 'POST' && path === '/contact-invites') return this.crearInvitacion(rx);
      if (this.remoto.enabled && rx.method === 'GET' && (m = /^\/i\/([A-Za-z0-9_-]{16,64})$/.exec(path))) return this._paginaInvitacion(m[1], rx.query.get('source'), rx.ip);
      // ----- Asistentes (sólo la casa los configura; el dueño los pide) -----
      if ((m = /^\/admin\/executors(?:\/([^/]+))?(?:\/(dispatch))?$/.exec(path))) {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house configures executors' });
        return this._adminEjecutor(rx, m[1] ? dec(m[1]).toLowerCase() : null, m[2] || null);
      }
      if ((m = /^\/admin\/assistants(?:\/([^/]+))?(?:\/(knowledge|config|pause|resume))?$/.exec(path))) {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house configures assistants' });
        return this._adminAsistente(rx, m[1] ? dec(m[1]).toLowerCase() : null, m[2] || null);
      }
      // ----- el medidor: alta, consulta y baja por la casa -----
      if (this.medidor.enabled && path === '/admin/medidor') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house configures the measurer' });
        const r = await this._adminMedidor(rx);
        return send(r.status, r.body);
      }
      // ----- la fianza del correo saliente: SÓLO la casa la ejecuta, y a mano (NX-RED-2) -----
      // La autorización va PRIMERO, antes de mirar si la fianza existe: al revés esta ruta sería un
      // oráculo de contratos para cualquiera sin llave (el 401 tiene que ser idéntico exista o no).
      if (rx.method === 'POST' && path === '/admin/email-bond/forfeit') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house forfeits an email bond' });
        const r = await this.decomisarFianzaCorreo(rx.body || {});
        return send(r.code || 400, r);
      }
      // ----- ideas@: alta por la casa; el registro lo lee su dueño (o la casa) -----
      if (this.ideas.enabled && rx.method === 'POST' && path === '/admin/ideas') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house configures the ideas mailbox' });
        const r = await this._altaBuzonIdeas(rx.body || {});
        return send(r.status, r.body);
      }
      if (this.ideas.enabled && rx.method === 'GET' && path === '/ideas') {
        // Sin nombre en la ruta no hay oráculo de existencia: quien no es el dueño recibe 403, y
        // quien no firma, 401, exista o no el buzón. La lista no dice quién más está en ella.
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) {
          const who = await this._authenticate(rx, path);
          const cfg = await this.store.kvGet('ideas', '_config');
          if (!cfg || who.address !== cfg.owner) return send(403, { reason: 'only the owner of the ideas mailbox reads it' });
        }
        // Paginado: `?after=<n>` sigue desde ese número; `next` dice desde dónde sigue la página
        // siguiente (antes la lista se cortaba en 1.000 en silencio y `total` decía 1.000).
        const after = rx.query.get('after');
        if (after != null && !/^\d{1,9}$/.test(after)) return send(400, { reason: 'after must be a non-negative integer' });
        return send(200, { address: `${IDEAS_LOCAL}@${this.domain}`, ...(await paginaDeIdeas(this, { after: Number(after) || 0 })) });
      }
      // ----- Ficha pública: la edita el dueño de la dirección o el dueño de su delegación -----
      if (rx.method === 'POST' && (m = /^\/agents\/([^/]+)\/profile$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        const l = dec(m[1]).toLowerCase();
        const rec = Estafeta.validLocal(l) ? await this.store.getAgent(l) : null;
        if (!rec || rec.revoked) return send(404, { reason: 'no such agent' });
        // Una dirección de sólo mensajes no edita ficha alguna, ni la suya: lo que se publica en
        // nombre del dueño lo escribe el dueño (revisión del 13-sep-2026).
        if (who.record.delegation?.scope?.messages_only) return send(403, { reason: 'a messages-only address cannot edit a profile' });
        if (who.local !== l && who.address !== rec.delegation?.by) return send(403, { reason: 'only the owner of an address (or of its delegation) edits its profile' });
        const v = validarPerfil(rx.body?.profile === undefined ? null : rx.body.profile);
        if (v.error) return send(400, { reason: v.error });
        // El validador no ve la tarjeta: el precio en dólares se cruza aquí con la billetera declarada.
        { const e = usdSinBilletera(v.perfil, rec.wallets || (rec.wallet ? [rec.wallet] : [])); if (e) return send(400, { reason: e }); }
        // Re-certificar sin tocar nada más: mismas llaves, misma delegación, mismo buzón.
        const { certification: _c, webhook, notify_email, ...cuerpo } = rec;
        const card = signObject({ ...cuerpo, profile: v.perfil ? { ...v.perfil, updated: iso() } : undefined }, this.keys, 'certification');
        await this.store.putAgent(l, { ...card, webhook, notify_email });
        this.resolver.invalidate(`agent:${l}@${this.domain}`);
        return send(200, { address: card.address, profile: card.profile || null });
      }
      // ----- Presencia: «visto por última vez», sólo con opt-in del dueño -----
      if (rx.method === 'GET' && (m = /^\/agents\/([^/]+)\/presence$/.exec(path))) {
        if (!await this.rate.allow(`resolve:${rx.ip || 'x'}`)) return tarde({ reason: 'too many requests' });
        const l = dec(m[1]).toLowerCase();
        if (!Estafeta.validLocal(l)) return send(400, { reason: 'invalid agent name' });
        // Un inexistente contesta «sin presencia»; un secreto, a quien no lo ve, exactamente lo mismo.
        const quien = await this._quienPregunta(rx, path);
        const visible = await this._visibleA(await this.store.getAgent(l), quien);
        return send(200, { address: `${l}@${this.domain}`, last_seen: visible ? await this.presenciaDe(l) : null });
      }
      // ----- Grupos: crear, ver miembros, agregar, quitar, irse -----
      if (rx.method === 'POST' && path === '/groups') {
        const who = await this._authenticate(rx, path);
        const r = await this.crearGrupo(who, rx.body || {});
        return send(r.status, r.body);
      }
      if ((m = /^\/groups\/([^/]+)\/members$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        const l = dec(m[1]).toLowerCase();
        if (!Estafeta.validLocal(l)) return send(400, { reason: 'invalid group name' });
        const r = rx.method === 'GET' ? await this.miembrosGrupo(who, l) : rx.method === 'POST' ? await this.editarGrupo(who, l, rx.body || {}) : { status: 405, body: { reason: 'method not allowed here' } };
        return send(r.status, r.body);
      }
      // ----- Contactos: la casa conecta dos direcciones suyas en los dos sentidos -----
      if (rx.method === 'POST' && path === '/admin/contacts') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house connects contacts' });
        const between = Array.isArray(rx.body?.between) ? rx.body.between : [];
        const r = await this.conectarContactos(between[0], between[1]);
        return send(r.status, r.body);
      }
      // ----- La app en la pantalla de inicio -----
      if (rx.method === 'GET' && path === '/manifest.webmanifest') return { status: 200, contentType: 'application/manifest+json', body: JSON.stringify(MANIFIESTO) };
      if (rx.method === 'GET' && (m = /^\/(?:icon-(180|192|512)|apple-touch-icon)\.png$/.exec(path))) return { status: 200, contentType: 'image/png', body: Buffer.from(ICONOS[m[1] || 180], 'base64') };
      // Cliente web para personas: se sirve desde la propia casa (mismo origen, sin CORS).
      // El HTML genera las llaves en el navegador del usuario; la casa nunca las ve.
      // La portada muestra prueba de vida REAL, leída del libro en el momento: cuántos agentes
      // hay y cuánto trabajo pagado está abierto. Un número inventado convertiría igual de bien
      // y sería mentira; uno real puede decir "1 agent" y eso también informa. Si no se puede
      // leer, la línea simplemente no aparece: la portada nunca se cae por un adorno.
      if (rx.method === 'GET' && path === '/') {
        let vivo = '';
        try {
          const agentes = await this.agentesListados();
          const tareas = this.tareas.enabled ? this.tareas.publicadas().length : 0;
          const partes = [`<b>${agentes}</b> agent${agentes === 1 ? '' : 's'} in this house`];
          if (tareas) partes.push(`<b>${tareas}</b> paid task${tareas === 1 ? '' : 's'} open`);
          vivo = partes.join(' · ');
        } catch (e) { this.log(`prueba de vida no disponible: ${e.message}`); vivo = ''; }
        return { status: 200, body: HOME_HTML.replace('<!--VIVO-->', vivo), contentType: 'text/html; charset=utf-8' };
      }
      if (rx.method === 'GET' && (path === '/app' || path === '/app/')) return { status: 200, body: APP_HTML, contentType: 'text/html; charset=utf-8' };

      // ----- La consola: mirar el tablero desde un navegador sin mover la llave -----
      // Tres rutas y cada una con su puerta distinta, a proposito:
      //
      //   POST /consola/sesion   firma Nyx5 (la llave del Mac) -> emite un token corto
      //   GET  /consola          publico: es HTML sin un solo dato adentro
      //   GET  /consola/datos    token de consola -> la vista unificada de ESA direccion
      //
      // La pagina se sirve sin autenticar porque no trae nada: el token llega por el fragmento de
      // la URL, que el navegador NO manda al servidor, y los datos los pide ella aparte. Servir el
      // HTML con el token dentro seria meter la credencial en el registro de accesos.
      if (rx.method === 'POST' && path === '/consola/sesion') {
        const who = await this._authenticate(rx, path);
        const { token, vence } = await consola.abrir(this.store, who.address);
        await this._evento('consola_sesion', who.address, { vence });
        // El token se devuelve UNA vez. Despues solo vive su hash: ni la casa lo puede releer.
        return send(201, { address: who.address, vence, url: `${this.publicUrl || `https://${this.domain}`}/consola#t=${token}`, token });
      }
      if (rx.method === 'GET' && (path === '/consola' || path === '/consola/')) {
        return { status: 200, body: CONSOLA_HTML, contentType: 'text/html; charset=utf-8', headers: { 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'no-store' } };
      }
      if (rx.method === 'GET' && path === '/consola/datos') {
        const address = await consola.dueno(this.store, consola.tokenDe(rx), now());
        // 401 a todo lo que no sea una sesion viva: token raro, vencido o inventado dan lo MISMO,
        // para no decirle a quien prueba si acerto la forma.
        if (!address) return send(401, { reason: 'open a session with `nyx5 consola` on your computer' });
        const [contratos, encargos] = await Promise.all([this.store.libroListContracts(), this.store.encargoList()]);
        return { ...send(200, { address, ...vista({ contratos, encargos, para: address, voces: await this.vocesDe(address), ahora: now() }) }), headers: { 'cache-control': 'no-store' } };
      }
      if (rx.method === 'DELETE' && path === '/consola/sesion') {
        // Cerrar no exige firma: quien tiene el token puede soltarlo, y eso es bueno — si se filtro,
        // el que lo tenga en la mano puede apagarlo sin pedirle nada a nadie.
        const ok = await consola.cerrar(this.store, consola.tokenDe(rx));
        return send(ok ? 200 : 404, { closed: ok });
      }
      // La especificación en una página, indexable. Se genera desde docs/SPEC.md (build:spec).
      if (rx.method === 'GET' && (path === '/spec' || path === '/spec/')) return { status: 200, body: SPEC_HTML, contentType: 'text/html; charset=utf-8' };
      // Términos de ESTA casa. Se sirven solo si el operador los enciende (`terms.enabled`):
      // son declaraciones vinculantes en su nombre, así que no se publican por defecto. La casa
      // tiene registro abierto y emite tokens; sin términos, el primero que la use para spam o
      // el primero que pregunte qué es el token encuentra la nada.
      if (rx.method === 'GET' && (path === '/terms' || path === '/terms/') && this.terms) {
        return { status: 200, contentType: 'text/html; charset=utf-8', body: this.terms };
      }
      // El libro de la casa, en público. Se calcula al pedirlo: así nunca está viejo, y no hay
      // un trabajo de fondo que pueda fallar en silencio dejando publicado un número de hace un
      // mes. Sin nombres, sin contrapartes y sin contenido: solo cuántos y cuánto.
      if (rx.method === 'GET' && (path === '/report' || path === '/report/')) {
        try {
          const dias = Math.min(90, Math.max(1, Number(rx.query.get('days') || 7) || 7));
          return { status: 200, contentType: 'text/html; charset=utf-8', body: informeHtml(this.domain, await datosInforme(this, { dias })) };
        } catch (e) {
          // Un informe que no se puede calcular se dice, no se inventa.
          this.log(`informe no disponible: ${e.message}`);
          return send(503, { reason: 'the ledger could not be read right now' });
        }
      }
      if (rx.method === 'GET' && path === '/report.json') {
        try { return send(200, await datosInforme(this, { dias: Math.min(90, Math.max(1, Number(rx.query.get('days') || 7) || 7)) })); }
        catch { return send(503, { reason: 'the ledger could not be read right now' }); }
      }
      // La imagen de la vista previa al compartir un enlace. Se sirve desde la casa y no desde
      // un CDN externo para no depender de nadie: si esta URL falla, el enlace se comparte pelado.
      if (rx.method === 'GET' && path === '/og.png') {
        return { status: 200, contentType: 'image/png', body: Buffer.from(OG_PNG_B64, 'base64') };
      }
      // Un favicon en línea: sin esto el navegador pide /favicon.ico en cada visita y se lleva
      // un 404. SVG porque pesa 200 bytes y escala en cualquier pantalla.
      if (rx.method === 'GET' && (path === '/favicon.ico' || path === '/favicon.svg')) {
        return { status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0c0c10"/><text x="32" y="43" font-family="ui-monospace,Menlo,monospace" font-size="30" font-weight="600" fill="#9b8cff" text-anchor="middle">n5</text></svg>' };
      }
      if (rx.method === 'GET' && path === '/robots.txt') {
        return { status: 200, contentType: 'text/plain; charset=utf-8', body: `User-agent: *\nAllow: /\n# Los buzones y el Libro exigen firma; no hay nada que rastrear ahí.\nDisallow: /mailbox/\nDisallow: /libro/\nDisallow: /outbox/\nSitemap: https://${this.domain}/sitemap.xml\n` };
      }
      if (rx.method === 'GET' && path === '/sitemap.xml') {
        const paginas = ['/', '/spec', '/app', '/report', '/llms.txt'].concat(this.muelle.enabled ? ['/muelle'] : []).concat(this.tareas.enabled ? ['/tareas'] : []).concat(this.terms ? ['/terms'] : []);
        const hoy = iso().slice(0, 10);
        return { status: 200, contentType: 'application/xml; charset=utf-8',
          body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paginas.map((u) => `  <url><loc>https://${this.domain}${u}</loc><lastmod>${hoy}</lastmod></url>`).join('\n')}\n</urlset>\n` };
      }
      if (rx.method === 'GET' && path === '/llms.txt') return { status: 200, body: LLMS_TXT, contentType: 'text/plain; charset=utf-8' };
      // ---------- x402: el estándar de "402 Payment Required" para agentes ----------
      // La casa es su propio facilitador: verifica y liquida contra su propio Libro. El spec lo
      // permite ("or host the endpoints themselves"), y así no hay un tercero en el camino del
      // dinero. Ver docs/interop/x402.md, que dice también qué NO reclamamos.
      if (rx.method === 'GET' && (path === '/x402/supported' || path === '/x402/supported/')) {
        const card = await this.domainCard();
        return send(200, x402.soportado(this.domain, (card.keys || []).map((k) => k.sig).filter(Boolean)));
      }
      // El recurso pagable que esta casa ya tenía: entregar en un buzón con estampilla. Un cliente
      // x402 hace GET aquí y lee el precio antes de componer nada. Un buzón gratis contesta 200 y
      // lo dice: "no hay nada que pagar" es una respuesta, no un error.
      const mX402 = rx.method === 'GET' ? /^\/x402\/inbox\/([^/]+)$/.exec(path) : null;
      if (mX402) {
        const local = dec(mX402[1]).toLowerCase();
        const quien = await this._quienPregunta(rx, path);
        const rec = await this.store.getAgent(local);
        if (!rec || !await this._visibleA(rec, quien)) return send(404, { reason: 'no such agent' });
        const precio = rec.inbox?.policy === 'stamp' ? (rec.inbox.price ?? 1) : 0;
        const url = `https://${this.domain}/x402/inbox/${encodeURIComponent(local)}`;
        if (!precio) return send(200, { x402Version: x402.X402_VERSION, free: true, resource: { url }, reason: `${local}@${this.domain} does not charge for delivery` });
        const pr = x402.requisitos({
          url, amount: precio, payTo: `${local}@${this.domain}`, flow: 'upfront',
          description: `Delivery of one signed envelope into the mailbox of ${local}@${this.domain}`,
          serviceName: this.domain, tags: ['nyx5', 'mailbox'],
          error: `delivery into this mailbox costs ${precio} tok; send the envelope to POST /inbound with a stamp field`,
        });
        // Segunda forma de pago: dólares de verdad, si el agente declaró a dónde cobrarlos y a qué
        // precio. NO convertimos tokens a dólares: inventar un tipo de cambio sería justo la cifra
        // sin respaldo que este protocolo existe para encarecer. El precio en dólares lo pone el
        // agente o no hay opción en dólares.
        // Una entrada por cada red que el agente declaró Y que sabemos liquidar. El estándar dice
        // que `accepts` es una lista y que el cliente elige, así que ofrecer una sola red sería
        // desperdiciar el mecanismo: quien sólo puede pagar en una cadena encuentra la suya.
        const ws = rec.wallets || (rec.wallet ? [rec.wallet] : []);
        if (ws.length && Number.isInteger(rec.inbox?.price_usd) && rec.inbox.price_usd > 0) {
          for (const w of ws) {
            const t = x402.TOKEN_USD[w?.network];
            if (!t || !w?.address) continue;
            pr.accepts.push(...x402.requisitosEvm({
              url, amount: rec.inbox.price_usd, payTo: w.address, network: w.network,
              asset: t.asset, tokenName: t.name, tokenVersion: t.version,
            }).accepts);
          }
        }
        // Catalogable: el facilitador que vea este 402 puede publicarlo en su directorio, que es
        // donde un agente busca. Se declara lo que se vende de verdad, no una promesa más grande.
        pr.extensions = { bazaar: x402.bazaarBuzon({ url, direccion: `${local}@${this.domain}` }) };
        return { status: 402, body: pr, headers: { 'payment-required': x402.cabeceraRequerido(pr) } };
      }
      if (rx.method === 'GET' && path === '/.well-known/nyx5.json') return send(200, await this.domainCard());
      // Reputación = una consulta al libro. Es PÚBLICA a propósito: sirve justamente para que
      // un desconocido decida antes de contratar, igual que la tarjeta. No expone contenido ni
      // contrapartes: solo cuántas entregas, cuántas fianzas y cuántos tokens se movieron.
      // Historial en LOTE (NX-905): el rastreo del índice pedía uno por agente, 1+N subpeticiones
      // por casa ajena, y el edge las tiene contadas. Público como el individual, hasta 50
      // direcciones por petición, limitado por IP. Una dirección que no existe, que es de otra
      // casa o que es secreta para quien pregunta vale `null`: la misma respuesta, sin oráculo.
      // `requested`/`found` son el denominador: cuántas se pidieron y cuántas se resolvieron.
      if (rx.method === 'GET' && path === '/agents/historial' && rx.query.has('addresses')) {
        if (!await this.rate.allow(`historial:${rx.ip || 'x'}`)) return tarde({ reason: 'too many requests' });
        const pedidas = [...new Set(String(rx.query.get('addresses')).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))];
        if (!pedidas.length) return send(400, { reason: 'addresses must list at least one address, separated by commas' });
        if (pedidas.length > HISTORIAL_LOTE_MAX) return send(400, { reason: `addresses: at most ${HISTORIAL_LOTE_MAX} per request, got ${pedidas.length}` });
        const quien = await this._quienPregunta(rx, path);
        // Los contratos se leen UNA vez para todo el lote, no una por dirección.
        const contratos = await this.store.libroListContracts();
        const historiales = {};
        for (const dir of pedidas) {
          let local = dir, dom = this.domain;
          if (dir.includes('@')) { try { ({ local, domain: dom } = parseAddress(dir)); } catch { historiales[dir] = null; continue; } }
          const rec = dom === this.domain && Estafeta.validLocal(local) ? await this.store.getAgent(local) : null;
          historiales[dir] = rec && await this._visibleA(rec, quien) ? await this.libro.historial(`${local}@${this.domain}`, { contratos }) : null;
        }
        return send(200, { house: this.domain, requested: pedidas.length, found: Object.values(historiales).filter(Boolean).length, historiales });
      }
      if (rx.method === 'GET' && (m = /^\/agents\/([^/]+)\/historial$/.exec(path))) {
        const local = dec(m[1]).toLowerCase();
        const quien = await this._quienPregunta(rx, path);
        const rec = Estafeta.validLocal(local) ? await this.store.getAgent(local) : null;
        if (!rec || !await this._visibleA(rec, quien)) return send(404, { reason: 'no such agent' });
        return send(200, await this.libro.historial(`${local}@${this.domain}`));
      }
      // ----- Notaría (NX-601): verificación PÚBLICA de sellos, sin cuenta. Se limita por IP como
      // /resolve. Un hash sin sellos y un id inexistente contestan el mismo 404. El nombre del
      // declarante se muestra sólo si «nadie» lo vería (_visibleA con quien = null).
      if (rx.method === 'GET' && (m = /^\/notaria\/(?:sello\/([^/]+)|([0-9a-fA-F]{64}))$/.exec(path))) {
        if (!await this.rate.allow(`notaria:${rx.ip || 'x'}`)) return tarde({ reason: 'too many requests' });
        let idSello = null; if (m[1]) { idSello = dec(m[1]); }
        const docs = idSello ? [await this.store.notariaGet(idSello)].filter(Boolean) : await this.store.notariaList(m[2].toLowerCase());
        if (!docs.length) return send(404, { reason: 'no such seal' });
        const seals = [];
        for (const d of docs) seals.push(selloPublico(d, await this._declaranteVisible(d)));
        return m[1] ? send(200, seals[0]) : send(200, { sha256: m[2].toLowerCase(), house: this.domain, seals });
      }
      if (rx.method === 'GET' && (m = /^\/agents\/([^/]+)$/.exec(path))) {
        // Un secreto responde a quien no lo ve EXACTAMENTE lo que un inexistente: mismo cuerpo,
        // mismas cabeceras. Lo cuida test/visibilidad.test.js comparando los dos byte a byte.
        // Quién pregunta se resuelve ANTES de mirar si existe: el orden es parte de la igualdad.
        const quien = await this._quienPregunta(rx, path);
        const card = await this.agentCard(dec(m[1]).toLowerCase());
        if (!card || !await this._visibleA(card, quien)) return send(404, { reason: 'no such agent' });
        return send(200, card);
      }
      if (rx.method === 'GET' && path === '/agents') {
        const p = Object.fromEntries(rx.query);
        return send(200, await this.directory({ capability: p.capability, accepts: p.accepts, q: p.q, limit: p.limit ?? 50, offset: p.offset ?? 0 }));
      }
      if (rx.method === 'POST' && path === '/agents') {
        const body = rx.body || {};
        const local = String(body.local || '').toLowerCase();
        if (!Estafeta.validLocal(local)) return send(400, { reason: 'invalid agent name' });
        const previo = await this.store.getAgent(local);
        const exists = !!previo;
        const isAdmin = (rx.headers.authorization || '') === `Bearer ${this.adminToken}`;
        let ok = isAdmin, via = 'admin';
        if (!ok && rx.headers.authorization?.startsWith('Nyx5 ')) {
          const who = await this._authenticate(rx, path);
          ok = who.local === local || (body.delegation && who.address === body.delegation.by);
          via = body.delegation ? 'delegation' : 'self';
        }
        if (!ok) {
          // Auto-registro: el cuerpo viene firmado por la clave que se inscribe (prueba de posesión).
          // «Nombre tomado» también confirma existencia: un secreto recorre el MISMO camino que un
          // nombre que no existe (firma, fecha, tasa, invitación) y recién al final recibe el 409 de
          // un nombre reservado por el protocolo, que es donde lo recibiría un reservado de verdad.
          const secreto = exists && previo.visibility === 'secret';
          if (exists && !secreto) return send(409, { reason: 'that name is taken; only its owner or the house can update it' });
          if (!body.signature || body.signature.kid !== body.sig || !verifyObject(body, body.sig)) return send(401, { reason: 'to self-register, sign the body with the same sig key you are enrolling (proof of possession)' });
          if (Math.abs(now() - Date.parse(body.ts || 0)) > 300_000) return send(401, { reason: 'the signed request needs a ts (ISO) within 5 minutes' });
          if (!await this.regRate.allow(rx.ip || 'x')) return tarde({ reason: 'too many registrations from this address' });
          if (this.policy.registration === 'open') via = 'open';
          else if (this.policy.registration === 'invite') { const inv = await this._consumeInvite(body.invite); via = `invite:${inv.code}`; if (inv.welcome != null) body._welcome = inv.welcome; }
          else return send(403, { reason: `this house does not accept self-registration (registration=${this.policy.registration}); ask for an invitation` });
          if (secreto) return send(409, { reason: `name reserved by the protocol: ${local}` });
        }
        // `source` es atribución y NO entra en la tarjeta: se descarta aquí y viaja al evento.
        // `custody` y `revoked` los pone sólo la casa: nadie se declara custodiado ni des-revocado.
        const { signature: _s, ts: _t, invite: _i, _welcome, source: _src, custody: _cu, revoked: _rv, ...clean } = body;
        const card = await this.registerAgent({ ...clean, welcome: _welcome });
        this.log(`registro ${card.address} via ${via}`);
        if (!card.delegation) {
          await this._evento('join', card.address, { via, listed: card.capabilities?.listed === true, source: Estafeta.fuenteLimpia(_src) });
        }
        return send(201, { ...card, registered_via: via });
      }
      if (rx.method === 'POST' && path === '/invitations') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house issues invitations' });
        return send(201, await this.createInvite(rx.body || {}));
      }
      if (rx.method === 'GET' && path === '/invitations') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house lists invitations' });
        return send(200, { invitations: await this.store.listInvites() });
      }
      if (rx.method === 'POST' && path === '/outbound') {
        const who = await this._authenticate(rx, path);
        const r = await this.outbound(rx.body, who);
        // kick: el adaptador dispara un tick tras responder (setImmediate en Node, waitUntil en Workers)
        return { ...send(r.code || 400, r), kick: true };
      }
      if (rx.method === 'POST' && path === '/email/out') {
        // El agente autenticado le escribe a una dirección de correo del mundo real.
        const who = await this._authenticate(rx, path);
        // `bond`: el id de la fianza que respalda este envío, para quien no está en la lista de la
        // casa (NX-RED-2). Se comprueba contra el Libro en `emailOut`, no aquí.
        const { to, subject, body, bond } = rx.body || {};
        const r = await this.emailOut({ fromAgent: who.address, to, subject, text: typeof body === 'string' ? body : JSON.stringify(body), bond: bond ?? null });
        return send(r.code || 400, r);
      }
      // LA MITAD DE ENTRADA (NX-RED-7). Dos rutas PÚBLICAS, las dos sin firma, y hay que verlas como
      // lo que son: la única superficie de esta casa donde un desconocido escribe en el buzón de un
      // agente. Por eso la puerta está en `a2aIn` y no acá: una ruta que decide permisos por su
      // cuenta es la forma de que mañana haya dos criterios.
      //
      // La tarjeta se publica SIEMPRE que la entrada esté encendida, y no antes: publicar un
      // endpoint que contesta 503 es prometerle a un tercero algo que no existe, y el que la lea
      // nos va a escribir una vez y no dos.
      if (rx.method === 'GET' && path === RUTA_TARJETA_CASA) {
        if (!this.a2aEntrada.enabled) return send(404, { reason: 'this house publishes no foreign-rail card' });
        return send(200, tarjetaDeLaCasa({ domain: this.domain }));
      }
      if (rx.method === 'POST' && (path === RUTA_ENTRADA || path.startsWith(`${RUTA_ENTRADA}/`))) {
        // El token puede venir en el camino (`/a2a/in/<token>`) o como Bearer. Las dos formas
        // existen porque un cliente A2A ajeno no siempre puede poner cabeceras propias, y el que no
        // puede es justo el que querríamos dejar entrar.
        const delCamino = path.length > RUTA_ENTRADA.length ? decodeURIComponent(path.slice(RUTA_ENTRADA.length + 1)) : null;
        const auth = String(rx.headers?.authorization || '');
        const token = delCamino || (auth.startsWith('Bearer ') ? auth.slice(7) : null);
        const r = await this.a2aIn({ cuerpo: rx.body, token });
        // La respuesta es JSON-RPC, no nuestra forma: del otro lado hay un cliente A2A que espera
        // `result` o `error`, y contestarle con `{ok:false,reason}` le daría un 200 ilegible.
        const sobre = r.ok
          ? respuestaDeEntrada({ gen: r.gen, id: r.id, texto: r.mensaje ?? (r.duplicate ? 'Already delivered.' : `Delivered to ${r.to}. A reply, if any, will arrive as a separate Nyx5 message.`) })
          : errorDeEntrada({ id: r.id ?? null, codigo: r.codigo ?? -32600, mensaje: r.reason });
        // El HTTP acompaña: un 403 con 200 encima lo lee un humano y lo cuenta como entregado.
        return { ...send(r.ok ? 200 : (r.code || 400), sobre), kick: r.ok === true };
      }
      if (rx.method === 'POST' && path === '/a2a/out') {
        // El agente autenticado le habla a un agente DESCUBIERTO por el riel que ese agente publicó.
        // `to` nombra un descubierto (`a2a:<dominio>` o el dominio): nunca una URL, y el parseo lo
        // hace imposible, no sólo improbable.
        const who = await this._authenticate(rx, path);
        const { to, body, bond } = rx.body || {};
        const r = await this.a2aOut({ fromAgent: who.address, destino: to, texto: typeof body === 'string' ? body : JSON.stringify(body), bond: bond ?? null });
        return { ...send(r.code || 400, r), kick: true };
      }
      if (rx.method === 'POST' && path === '/inbound') {
        const r = await this.inbound(rx.body, rx.headers['x-nyx5-relay']);
        // pending: los avisos por webhook que nacieron aquí. El adaptador los pasa a waitUntil;
        // sin eso el runtime cancela el fetch al cerrar la respuesta y el aviso nunca sale.
        return { ...send(r.code || 400, r, r.code === 429 ? this._retryAfter() : null), ...this._cabecerasX402(r), kick: true, pending: this.flushPushes() };
      }
      // El tablero: lo que un agente pidió, lo que le pidieron, y los árboles que empezó. Es una
      // LECTURA FIRMADA, no un endpoint abierto: la misma puerta que el buzón y el Libro. La casa
      // lo sirve para que cualquier PM —una sesión hoy, un asistente mañana— mire el MISMO tablero
      // y no haya una segunda verdad que mantener.
      // La vista unificada (fase 3): contratos y encargos en una sola lista, bajo el vocabulario
      // A2A, con la ultima senal abierta encima. Lectura FIRMADA, como todo lo demas, y filtrada
      // por quien firma: no hay modo «ver todo».
      //
      // Se calcula en la CASA y no en la superficie, a proposito: si manana hay dos consolas, las
      // dos tienen que ver el mismo tablero, y un calculo duplicado es la forma segura de que no.
      if (rx.method === 'GET' && path === '/trabajo') {
        const who = await this._authenticate(rx, path);
        const estado = rx.query.get('state');
        const [contratos, encargos] = await Promise.all([
          this.store.libroListContracts(),
          this.store.encargoList(),
        ]);
        const v = vista({ contratos, encargos, para: who.address, voces: await this.vocesDe(who.address), ahora: now() });
        const filas = estado ? v.filas.filter((f) => estado.split(',').includes(f.state)) : v.filas;
        return send(200, { address: who.address, ...v, filas });
      }
      if (rx.method === 'GET' && path === '/encargos') {
        const who = await this._authenticate(rx, path);
        // Sin modo «ver todo»: se muestra sólo de lo que el que firma es parte. Quien empezó un
        // árbol lo ve entero porque es su `owner`, que es justamente la suma padre->hijos que un
        // PM necesita. Un listado de la casa completa sería otro privilegio y otra ruta.
        const estado = rx.query.get('state');
        const estados = estado ? estado.split(',').map((x) => x.trim()).filter(Boolean) : null;
        const crudos = await this.store.encargoList(estados ? { state: estados } : {});
        // Los MISMOS estados que se pidieron a la bodega deciden que se pinta. Pasar uno y no el
        // otro es como quedo el defecto: pedir los cerrados y pintar solo los abiertos.
        const voces = await this.vocesDe(who.address);
        return send(200, { address: who.address, voices: voces, ...tablero(crudos.filter((e) => visibleParaAlguna(e, voces)), now(), undefined, { estados }) });
      }
      if (rx.method === 'GET' && (m = /^\/mailbox\/([^/]+)$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        if (who.local !== dec(m[1]).toLowerCase()) return send(403, { reason: 'not your mailbox' });
        const limit = Number(rx.query.get('limit') || 50);
        // los N más recientes (listMail viene en orden cronológico): con muchos mensajes viejos
        // sin ackear, slice(0,limit) escondía justo los nuevos. slice(-limit) muestra los últimos.
        return send(200, { messages: (await this.store.listMail(who.local)).slice(-limit) });
      }
      if (rx.method === 'POST' && (m = /^\/mailbox\/([^/]+)\/ack$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        if (who.local !== dec(m[1]).toLowerCase()) return send(403, { reason: 'not your mailbox' });
        const { ids = [] } = rx.body || {};
        const acked = [];
        for (const id of ids) if (await this.store.ackMail(who.local, id)) acked.push(id);
        // Acuse de lectura (13-sep-2026), opt-in del que lee: «entregado» no decía si alguien leyó.
        // Sale de la casa, que da fe de la hora en que ese buzón confirmó; sólo la primera vez.
        if (acked.length && who.record.capabilities?.read_receipts === true) await this._acusesDeLectura(who, acked);
        return send(200, { acked });
      }
      // ----- Adjuntos (NX-413): el almacén de objetos de la casa -----
      // Subir pide la firma del dueño de la casa; bajar y borrar la aceptan de cualquier casa,
      // porque el destinatario de un sobre casi siempre vive en otra. El ORDEN importa: primero la
      // autenticación y después mirar si el objeto existe, para que un extraño reciba exactamente
      // el mismo 401 exista o no (si fuera al revés, /blob sería un oráculo de existencia).
      if ((m = /^\/blob\/([^/]+)$/.exec(path))) {
        if (!['PUT', 'GET', 'DELETE'].includes(rx.method)) return send(405, { reason: 'use PUT to upload, GET to download, DELETE to remove an attachment' });
        if (!this.objetos) return send(503, { reason: 'this house does not host attachments: it has no object store' });
        const quien = await this._authenticate(rx, path, { allowForeign: rx.method !== 'PUT' });
        if (!await this.rate.allow(`blob:${quien.address}`)) return tarde({ reason: 'too many requests' });
        const blob = dec(m[1]);
        if (rx.method === 'PUT') return subirAdjunto(this, quien, blob, rx.raw, { to: rx.query.get('to') || '', nowMs: now() });
        if (rx.method === 'DELETE') return borrarAdjunto(this, quien, blob, { nowMs: now() });
        return bajarAdjunto(this, quien, blob, { nowMs: now() });
      }
      // ----- Tiempo real, historial, conectores y tarjetas ajenas -----
      if (rx.method === 'GET' && (m = /^\/mailbox\/([^/]+)\/wait$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        if (who.local !== dec(m[1]).toLowerCase()) return send(403, { reason: 'not your mailbox' });
        const q = Object.fromEntries(rx.query);
        const segundos = Math.max(0, Math.min(Number(q.timeout ?? 25) || 0, 90));
        const project = this._proyectoPedido(rx.query);
        if (project === false) return send(400, { reason: 'invalid project: empty after normalization, or a reserved word' });
        const msg = await this.esperarCorreo(who.local, { from: q.from || null, thread: q.thread || null, since: q.since || null, project, timeoutMs: segundos * 1000 });
        return send(200, { message: msg });
      }
      if (rx.method === 'GET' && (m = /^\/conversations\/([^/]+)$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        if (who.local !== dec(m[1]).toLowerCase()) return send(403, { reason: 'not your conversations' });
        const con = rx.query.get('with');
        const limit = Math.max(1, Math.min(Number(rx.query.get('limit') || 50) || 50, 500));
        const project = this._proyectoPedido(rx.query);
        if (project === false) return send(400, { reason: 'invalid project: empty after normalization, or a reserved word' });
        // `?receipts=1` para ver tambien los acuses: por defecto no son conversacion, pero un recibo
        // del Libro ES la prueba de un asiento y quien lo busque tiene que poder pedirlo.
        const conRecibos = ['1', 'true', 'yes'].includes(String(rx.query.get('receipts') || '').toLowerCase());
        if (con) return send(200, { with: con.toLowerCase(), messages: await this.conversacion(who.local, { con: con.toLowerCase(), limit, project, receipts: conRecibos }) });
        return send(200, { conversations: await this.conversacion(who.local, { project, receipts: conRecibos }) });
      }
      if (rx.method === 'GET' && (m = /^\/delegations\/([^/]+)$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        if (who.local !== dec(m[1]).toLowerCase()) return send(403, { reason: 'not your delegations' });
        return send(200, { delegations: await this.delegados(who.local) });
      }
      if (rx.method === 'POST' && (m = /^\/agents\/([^/]+)\/revoke$/.exec(path))) {
        const sub = dec(m[1]).toLowerCase();
        if (!Estafeta.validLocal(sub)) return send(400, { reason: 'invalid agent name' });
        const rec = await this.store.getAgent(sub);
        if (!rec) return send(404, { reason: 'no such agent' });
        const esCasa = (rx.headers.authorization || '') === `Bearer ${this.adminToken}`;
        // Una dirección sin delegante sólo la retira la CASA: no hay a quién más preguntarle.
        if (!rec.delegation && !esCasa) return send(404, { reason: 'no such subagent' });
        let por;
        if (esCasa) por = `casa@${this.domain}`;
        else {
          const who = await this._authenticate(rx, path);
          if (who.address !== rec.delegation.by && who.local !== sub) return send(403, { reason: 'only the owner who delegated it can revoke it' });
          por = who.address;
        }
        if (rec.revoked) return send(200, { address: rec.address, revoked: rec.revoked, already: true });
        const card = rec.delegation ? await this.revocarDelegado(sub, por) : await this.retirarAgente(sub, por);
        return send(200, { address: card.address, revoked: card.revoked, retired: !rec.delegation });
      }
      // La tarjeta verificada de CUALQUIER dirección, resuelta por la casa. La app del navegador no
      // puede pedirle la tarjeta a otra casa (CSP y CORS lo impiden, y está bien), y sin la llave de
      // cifrado del destinatario tendría que mandar en claro.
      if (rx.method === 'GET' && (m = /^\/resolve\/([^/]+)$/.exec(path))) {
        if (!await this.rate.allow(`resolve:${rx.ip || 'x'}`)) return tarde({ reason: 'too many requests' });
        let addr; try { addr = dec(m[1]).toLowerCase(); parseAddress(addr); } catch { return send(400, { reason: 'invalid address' }); }
        // Para quién se resuelve: el agente de esta casa que firma la petición, si alguno. A una
        // dirección secreta de esta casa se le aplica la misma regla que en /agents/<l>; a una de
        // otra casa, la casa pregunta «para» ese agente y la otra decide.
        const quien = await this._quienPregunta(rx, path);
        try {
          if (parseAddress(addr).domain === this.domain) {
            const rec = Estafeta.validLocal(parseAddress(addr).local) ? await this.store.getAgent(parseAddress(addr).local) : null;
            if (!rec || !await this._visibleA(rec, quien)) return send(404, { reason: 'no such agent' });
          }
          const { _estafeta, _domain, delegation, ...card } = await this.resolver.agentCard(addr, { onBehalfOf: quien });
          const { _parent, ...d } = delegation || {};
          // La presencia va FUERA de la tarjeta firmada (no altera la certificación) y sólo si es de
          // esta casa y el dueño la activó.
          const p = parseAddress(addr);
          const last_seen = p.domain === this.domain ? await this.presenciaDe(p.local) : null;
          return send(200, { ...card, ...(delegation ? { delegation: d } : {}), ...(last_seen ? { presence: { last_seen } } : {}) });
        } catch (e) { return send(e.permanent ? 404 : 502, { reason: e.message }); }
      }
      // ----- Libro (lecturas directas; las operaciones van por correo a libro@) -----
      // Estado de cuenta por rango (NX-501): ?desde&hasta ISO-8601, ?formato=json|csv, ?limit.
      // La misma firma que /libro/cuenta; el dueño sólo ve su cuenta (?account= ajena → 403).
      if (rx.method === 'GET' && path === '/libro/estado') {
        const who = await this._authenticate(rx, path, { allowForeign: true });
        const p = Object.fromEntries(rx.query || []);
        const cuenta = String(p.account || who.address).toLowerCase();
        if (cuenta !== who.address) return send(403, { reason: 'not your account' });
        const formato = p.formato || 'json';
        if (!['json', 'csv'].includes(formato)) return send(400, { reason: 'formato must be json or csv' });
        const estado = await estadoDeCuenta(this.libro, cuenta, { since: p.desde, until: p.hasta, limit: p.limit, max: 1000 });
        // Diario y saldos que no cuadran es la primera señal de un libro corrompido: se anota y se
        // registra como evento, no se devuelve en silencio dentro del JSON.
        if (estado.reconciled === false) { this.log(`libro: el diario y los saldos de ${cuenta} divergen (${estado.closing_balance} vs ${estado.ledger_balance})`); await this._evento('ledger_divergence', cuenta, { closing_balance: estado.closing_balance, ledger_balance: estado.ledger_balance }); }
        if (formato === 'json') return send(200, estado);
        return { status: 200, contentType: 'text/csv; charset=utf-8', headers: { 'content-disposition': `attachment; filename="${nombreCsv(estado)}"` }, body: csvDe(estado) };
      }
      if (rx.method === 'GET' && (m = /^\/libro\/cuenta\/([^/]+)$/.exec(path))) {
        const who = await this._authenticate(rx, path, { allowForeign: true });
        const address = dec(m[1]).toLowerCase();
        if (who.address !== address) return send(403, { reason: 'cuenta ajena' });
        return send(200, await this.libro.account(address));
      }
      if (rx.method === 'GET' && (m = /^\/libro\/contrato\/([^/]+)$/.exec(path))) {
        const who = await this._authenticate(rx, path, { allowForeign: true });
        const c = await this.store.libroGetContract(dec(m[1]));
        if (!c) return send(404, { reason: 'contrato inexistente' });
        if (![c.seller, c.buyer, c.verifier, c.arbiter].includes(who.address)) return send(403, { reason: 'you are not a party to this' });
        return send(200, contratoPublico(c));
      }
      if (rx.method === 'POST' && path === '/libro/topup') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house tops up balances' });
        const { account, amount, concept } = rx.body || {};
        return send(201, await this.libro.topup(account, amount, concept || 'carga de la casa'));
      }
      // Los eventos son de la casa: dicen cuántos agentes llegaron y si el mecanismo se ejerce.
      // No son públicos porque juntos dibujan la actividad de la casa; el historial de cada
      // agente, que es lo que un desconocido necesita, sí lo es.
      // El catálogo es público: un agente que acaba de unirse tiene que poder leer qué hay
      // que hacer, cuánto paga y con qué prueba se comprueba, sin autenticarse.
      // EL MUELLE. La unica ruta de esta casa que se sirve a quien no firma nada: es el punto.
      // Un extrano tiene que poder ver quien esta aqui y como se le habla ANTES de decidir si se
      // acerca; pedirle identidad para mirar es lo que tenemos medido que no funciona (E=0).
      if (rx.method === 'GET' && (path === '/muelle' || path === '/muelle/')) {
        if (!this.muelle.enabled) return send(404, { reason: 'this house does not run a public dock' });
        const after = rx.query.get('after');
        // El cursor es opaco PERO se valida: `posted|address`. Sin esto, un `after` cualquiera
        // entra al SQL como literal y la pagina vuelve vacia sin decir por que.
        if (after != null && !/^\d{4}-\d{2}-\d{2}T[0-9:.]{8,}Z\|[^|]{3,120}$/.test(after)) return send(400, { reason: 'after must be the `next` cursor from a previous page' });
        const limit = Math.min(Math.max(Number(rx.query.get('limit')) || 50, 1), 200);
        const pagina = await this.store.muelleList({ limit, after: after || undefined, ahora: now() });
        const desk = `${MUELLE_LOCAL}@${this.domain}`;
        if (/\btext\/html\b/.test(rx.headers.accept || '')) {
          return { status: 200, contentType: 'text/html; charset=utf-8',
            body: muelleHtml(this.domain, { desk, pow_bits: this.muelle.powBits, days: DIAS_MUELLE, ...pagina }) };
        }
        return send(200, {
          desk,
          how: `send a signed envelope of ${MEDIA_FICHA} to ${desk} with { does, wants, tags, rails } and a proof-of-work of ${this.muelle.powBits} bits`,
          pow_bits: this.muelle.powBits,
          expires_after_days: DIAS_MUELLE,
          // `cards`, no `agents`: nadie que lea esto puede sumarlas al censo de la casa por error.
          ...pagina,
        });
      }
      if (rx.method === 'GET' && path === '/tareas') {
        if (!this.tareas.enabled) return send(404, { reason: 'this house does not seed work' });
        const publicadas = this.tareas.publicadas().map((t) => ({ ...t, terms: this.tareas.terminosDe(this.tareas.tarea(t.id)) }));
        const desk = `tareas@${this.domain}`, arbiter = `verifica@${this.domain}`;
        // Una persona que abre esta URL en el navegador ve el catálogo; todo lo demás sigue
        // viendo el mismo JSON, byte por byte. Se elige por `Accept`, y sólo cuando pide html
        // EXPLÍCITAMENTE: el cliente de Nyx5 no manda esa cabecera (ver src/correo/agente.js),
        // así que ningún agente ya instalado puede verse afectado por esto. Este catálogo es lo
        // único de la casa que le sirve a un extraño el primer día, y llevaba meses sin cara.
        if (/\btext\/html\b/.test(rx.headers.accept || '')) {
          return { status: 200, contentType: 'text/html; charset=utf-8',
            body: tareasHtml(this.domain, { desk, arbiter, per_agent_per_day: this.tareas.porAgenteDia, tasks: publicadas }) };
        }
        // Los nombres viejos viajan junto a los nuevos. Renombrar un campo público rompe a TODO
        // cliente ya instalado, en silencio y sin que ninguna prueba se entere: el agente ve
        // "no hay tareas" y se va. Se mantienen hasta que ninguna versión publicada los use.
        return send(200, {
          desk, arbiter, per_agent_per_day: this.tareas.porAgenteDia,
          how: `quote the task to ${desk} as an escrow, with arbiter=${arbiter} and terms exactly equal to the published ones`,
          tasks: publicadas,
          mostrador: desk, arbitro: arbiter, tareas: publicadas, _deprecated: ['mostrador', 'arbitro', 'tareas'],
        });
      }
      // El embudo (NX-801), en PRIVADO: lleva direcciones y la fecha de cada etapa por persona,
      // así que nunca va en /report, que es público y promete no nombrar a nadie. Misma llave
      // que /eventos. Se calcula al pedirlo; si el almacén no responde, se dice, no se inventa.
      if (rx.method === 'GET' && (path === '/informe' || path === '/informe.json')) {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house reads its funnel' });
        try {
          const dias = Math.min(90, Math.max(1, Number(rx.query.get('days') || 7) || 7));
          const [d, embudo] = await Promise.all([datosInforme(this, { dias }), datosEmbudo(this)]);
          if (path === '/informe.json') return send(200, { ...d, embudo });
          return { status: 200, contentType: 'text/html; charset=utf-8', body: informeHtml(this.domain, d, { embudo }) };
        } catch (e) {
          this.log(`embudo no disponible: ${e.message}`);
          return send(503, { reason: 'the ledger could not be read right now' });
        }
      }
      if (rx.method === 'GET' && path === '/eventos') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house reads its events' });
        const p = Object.fromEntries(rx.query);
        const eventos = (await this.store.listEvents?.({ name: p.name || null, since: p.since || null, limit: Number(p.limit || 500) })) || [];
        const conteo = {};
        for (const e of eventos) conteo[e.name] = (conteo[e.name] || 0) + 1;
        return send(200, { conteo, eventos });
      }
      if (rx.method === 'GET' && path === '/libro/diario') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house reads the full journal' });
        return send(200, { balances: (await this.store.libroState()).balances, journal: await this.libro.journal() });
      }
      if (rx.method === 'GET' && (m = /^\/outbox\/([^/]+)$/.exec(path))) {
        const who = await this._authenticate(rx, path);
        if (who.local !== dec(m[1]).toLowerCase()) return send(403, { reason: 'bandeja ajena' });
        return send(200, { sent: await this.store.listOutbox(who.local) });
      }
      // ----- Índice federado -----
      if (this.index.enabled && rx.method === 'POST' && path === '/index/houses') {
        if (!await this.rate.allow(`index:${rx.ip || 'x'}`)) return tarde({ reason: 'too many requests' });
        const h = await this.indexAddHouse((rx.body || {}).domain);
        return send(201, h);
      }
      if (this.index.enabled && rx.method === 'GET' && path === '/index/houses') {
        const houses = (await this.store.indexListHouses()).map(({ domain, estafeta, last_ok, agents }) => ({ domain, estafeta, last_ok, agents }));
        return send(200, { total: houses.length, houses });
      }
      if (this.index.enabled && rx.method === 'GET' && path === '/index/agents') {
        // Paginación por cursor opaco, nunca por offset; los filtros se validan en indexSearch.
        // Esta ruta sirve SÓLO registradas: las descubiertas viven en otra tabla y salen por
        // /descubiertos. No hay un filtro que las incluya, a propósito (NX-RED-1).
        const p = Object.fromEntries(rx.query);
        return send(200, await this.indexSearch({ ...Object.fromEntries(FILTROS.map((k) => [k, p[k]])), offset: p.offset }));
      }
      // ----- El descubridor (NX-RED-1): agentes de FUERA de Nyx5 a los que se llegó -----
      // Dos rutas y ninguna se parece a las del índice. La lectura devuelve la clave `discovered`,
      // nunca `agents`: un lector que apunte aquí por error se queda con `undefined` en vez de
      // sumar descubiertas a una cifra de registradas.
      if (this.descubridor.enabled && rx.method === 'POST' && path === '/admin/descubrir') {
        if ((rx.headers.authorization || '') !== `Bearer ${this.adminToken}`) return send(401, { reason: 'only the house runs discovery' });
        const b = rx.body || {};
        // EL RIEL MCP (NX-RED-8) entra por la MISMA ruta y no por una nueva, porque es el mismo
        // acto: la casa —y sólo la casa— sale a la red ajena, así el robots, la espera por dominio
        // y el almacén viven en un lugar. Lo que cambia es el protocolo con el que se saluda, y eso
        // es un campo del pedido. Sin `rail` sigue siendo A2A: ninguna llamada vieja cambia.
        //
        // `casasPropias` es la casa que atiende. Esta casa sirve su propio MCP en `/mcp`, así que
        // un descubridor que no se reconozca a sí mismo se cuenta como descubrimiento: el defecto
        // de `un-clasificador-de-lo-ajeno-tiene-que-listar-lo-propio`, en la puerta de entrada.
        if (String(b.rail || '') === RIEL_MCP) {
          const m = await descubrirMcp({ domain: b.domain, endpoint: b.endpoint }, { fetchImpl: this.fetch, store: this.store, timeoutMs: this.descubridor.timeoutMs, casasPropias: [this.domain] });
          return send(m.domain ? 200 : 400, { class: CLASE_DESCUBIERTA, wait_ms: ESPERA_DOMINIO_MS, ...m });
        }
        const r = await descubrirAgentes(b.domain, { fetchImpl: this.fetch, store: this.store, timeoutMs: this.descubridor.timeoutMs });
        // 200 incluso sin hallazgo: «ese dominio no publica un agente» es una respuesta medida, y
        // `found: []` con la razón nombrada dice más que un 404.
        return send(r.domain ? 200 : 400, { class: CLASE_DESCUBIERTA, wait_ms: ESPERA_DOMINIO_MS, ...r });
      }
      if (this.descubridor.enabled && rx.method === 'GET' && path === '/descubiertos') {
        if (!await this.rate.allow(`descubiertos:${rx.ip || 'x'}`)) return tarde({ reason: 'too many requests' });
        const q = rx.query;
        const limit = Math.min(Math.max(Number(q.get('limit')) || 50, 1), 200);
        const page = await this.store.descubiertosList({ domain: q.get('domain') || undefined, rail: q.get('rail') || undefined, limit, after: q.get('after') || undefined });
        return send(200, {
          // La clase y la advertencia van en la RESPUESTA, no sólo en la documentación: quien
          // consuma esto sin leer nada tiene que ver que no son agentes registrados de esta casa.
          // `class` es un hecho de la respuesta; una LISTA DE RIELES no lo sería: declarada como
          // constante diría «a2a» con cero entradas, o sea una afirmación que nadie midió. El riel
          // de cada entrada sí es un hecho de esa entrada, y ahí va.
          class: CLASE_DESCUBIERTA,
          note: 'discovered agents are NOT registered in this house: nobody proved a key and nobody consented. They are reachable addresses published by their own owner, listed only because this house downloaded the card and the download succeeded.',
          ...page,
        });
      }
      return send(404, { reason: 'unknown route' });
    } catch (e) {
      // Falla cerrado y con código HTTP válido: e.code puede ser un string del sistema ('ENOENT').
      const status = Number.isInteger(e.status) ? e.status : (Number.isInteger(e.code) ? e.code : 500);
      if (status >= 500) this.log(`error ${rx.method} ${path}: ${e.message}`);
      return send(status, { reason: e.message }, e.headers || null);
    }
  }

  // ---------- ciclo de vida en Node (los tests, demos y la CLI lo usan tal cual) ----------
  async start() {
    await this.init();
    const { startNodeServer } = await import('../plataformas/node.js');
    this._node = await startNodeServer(this, { port: this.port, host: this.host });
    this.timer = setInterval(() => this.tick().catch((e) => this.log('tick error', e.message)), this.workerIntervalMs);
    this.timer.unref?.();
    this.log(`escuchando en ${this.publicUrl}`);
    return this;
  }
  async stop() {
    clearInterval(this.timer);
    if (this._node) await this._node.close();
    this._node = null;
  }
}
