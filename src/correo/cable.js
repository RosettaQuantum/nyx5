// Nyx5/1 — EL CABLE: la punta que sirve para CUALQUIER computador, sin túnel.
//
// El timbre por webhook (`timbre.js`) sólo le sirve a quien TIENE dirección: un Worker, un VPS,
// otra casa. Un computador detrás de un router no tiene ninguna, así que para usarlo había que
// levantarle un túnel con nombre, un registro DNS y una URL pública — por persona. Eso no escala
// a los agentes de John, ni de Pauli, ni de nadie: es infraestructura por cabeza.
//
// El cable da vuelta la dirección del alambre. El computador abre UNA conexión hacia la casa y la
// sostiene; cuando llega un sobre, la casa escribe por ese mismo alambre y suena del otro lado.
// Nadie pregunta nada, nadie necesita dirección propia, y el router no tiene que dejar entrar a
// nadie porque la conexión la abrió el de adentro. Es lo que hace cualquier chat del mundo.
//
// POR QUÉ NO CUESTA (medido en la documentación de Cloudflare, 15-dic-2026). La casa sostiene el
// socket dentro de un Durable Object con la API de HIBERNACIÓN: el cliente sigue conectado
// mientras el objeto duerme fuera de memoria, y un objeto que hiberna NO paga duración. Los
// latidos se contestan solos (`setWebSocketAutoResponse`) sin despertarlo. El plan gratuito trae
// 100.000 pedidos y 13.000 GB-s al día, así que un cable quieto no cuesta nada y un timbrazo
// cuesta un pedido. La alternativa obvia —sostener una respuesta HTTP abierta (SSE)— se descartó
// con el número: una respuesta pendiente mantiene el objeto EN MEMORIA, y un solo cable abierto
// un día son 10.800 GB-s. Dos cables no caben en el plan gratuito. Por eso es WebSocket.
//
// TRES DECISIONES QUE NO SE NEGOCIAN
//
//   1. EL TIMBRE NUNCA ENTREGA, SÓLO SUENA. Por el cable viaja quién llamó (`id`, `from`, `to`,
//      `type`), jamás el cuerpo. Es el mismo contrato que el riel del webhook, donde la firma de
//      la casa no cubre el cuerpo: así el cerebro que se despierta es IDÉNTICO en los dos rieles y
//      siempre lee su propio buzón por el camino autenticado. El buzón es la cola: el timbre no
//      consume nada, y un comando que falla no pierde trabajo.
//
//   2. ABRIR EL CABLE ES UNA PETICIÓN AUTENTICADA. El handshake lleva la cabecera `Nyx5` de
//      siempre, que amarra método, ruta y casa, y la casa comprueba además que el buzón sea el
//      tuyo. Sin eso, cualquiera que adivine una dirección escucha los timbrazos de otro.
//
//   3. UN ACUSE NO DESPIERTA (`timbre.js`). El bucle medido el 15-dic —nueve timbrazos en tres
//      minutos, seis de `postmaster@`— no es del webhook: es de cualquier cerebro que conteste.
//      Por eso la política del despertar vive en UN módulo y los dos rieles la comparten.
//
// Y LA TRAMPA DEL COMPUTADOR QUE SE DUERME: al cerrarse la tapa, el cable se corta. No se pierde
// nada (el buzón guarda), pero al volver hay que DRENAR lo que llegó mientras tanto, o el agente
// despierta sin enterarse. Reconectar sin drenar es el defecto silencioso de este diseño.
//
// Este módulo es el protocolo y nada más: marcos, handshake, el aviso y el registro de cables
// abiertos. Carga limpio en Workers (`node:net`/`node:tls` entran por import dinámico, como en
// `agente.js`) y no sabe de modelos, cupos ni procesos.

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const MARCO_MAX = 64 * 1024;      // nadie nos manda nada grande por aquí: un marco mayor se cierra
export const LATIDO_MS = 40_000;          // el router olvida una conexión quieta; 40 s la mantiene viva
export const LATIDO = 'nyx5';             // el texto del latido, contestado por la casa SIN despertarla
export const RUTA = (local) => `/mailbox/${encodeURIComponent(local)}/cable`;

// ---------- handshake ----------
// La llave de aceptación prueba que del otro lado contestó un WebSocket de verdad y no un proxy
// que repite el 101: sin comprobarla, un intermediario puede dejar el socket colgado para siempre.
export async function aceptacion(clave) {
  const d = await crypto.subtle.digest('SHA-1', Buffer.from(`${String(clave)}${GUID}`, 'utf8'));
  return Buffer.from(d).toString('base64');
}

export function rutaDeCable(path) {
  const m = /^\/mailbox\/([^/]+)\/cable$/.exec(String(path || ''));
  if (!m) return null;
  try { return decodeURIComponent(m[1]).toLowerCase(); } catch { return null; }
}

export function esUpgrade(headers = {}) {
  const h = (k) => String(headers[k] || headers[k.toLowerCase()] || '').toLowerCase();
  return h('upgrade') === 'websocket';
}

// ---------- el aviso ----------
// Lo único que viaja. `type` va porque la política del despertar lo necesita para no entrar en el
// bucle de los acuses, y el cuerpo NO va por decisión, no por falta de espacio.
// `para` es el buzón al que se le está tocando, y NO la lista `to` del sobre: un sobre con varios
// destinatarios le contaría a cada uno quién más lo recibió, que no es asunto suyo y que la casa
// no tiene por qué repartir. El timbrazo es personal.
export function timbrazo(env, { para, ahora } = {}) {
  return { ring: { id: env.id, from: env.from, to: para || null, type: env.type || null, at: ahora || new Date().toISOString() } };
}

// ---------- marcos (RFC 6455, lo mínimo honesto) ----------
// Servidor -> cliente va SIN máscara; cliente -> servidor va SIEMPRE enmascarado. No es decoración:
// un marco del cliente sin máscara es protocolo roto y hay que cerrarlo.
export function marco(datos, { mask = false, opcode = 1 } = {}) {
  const carga = Buffer.isBuffer(datos) ? datos : Buffer.from(String(datos), 'utf8');
  const n = carga.length;
  const corto = n < 126 ? n : n <= 0xffff ? 126 : 127;
  const extra = corto === 126 ? 2 : corto === 127 ? 8 : 0;
  const out = Buffer.alloc(2 + extra + (mask ? 4 : 0) + n);
  out[0] = 0x80 | (opcode & 0x0f);
  out[1] = (mask ? 0x80 : 0) | corto;
  if (corto === 126) out.writeUInt16BE(n, 2);
  else if (corto === 127) out.writeBigUInt64BE(BigInt(n), 2);
  let p = 2 + extra;
  if (mask) {
    const llave = Buffer.from(crypto.getRandomValues(new Uint8Array(4)));
    llave.copy(out, p); p += 4;
    for (let i = 0; i < n; i++) out[p + i] = carga[i] ^ llave[i & 3];
  } else carga.copy(out, p);
  return out;
}

// Devuelve { falta:true } mientras no haya marco completo, { error } si el marco es inválido o
// pasado de tamaño, o el marco leído con cuántos bytes consumió.
export function leerMarco(buf) {
  if (buf.length < 2) return { falta: true };
  const fin = !!(buf[0] & 0x80);
  const opcode = buf[0] & 0x0f;
  const enmascarado = !!(buf[1] & 0x80);
  const corto = buf[1] & 0x7f;
  let p = 2;
  let n = corto;
  if (corto === 126) { if (buf.length < 4) return { falta: true }; n = buf.readUInt16BE(2); p = 4; }
  else if (corto === 127) {
    if (buf.length < 10) return { falta: true };
    const g = buf.readBigUInt64BE(2);
    if (g > BigInt(MARCO_MAX)) return { error: 'frame too large' };
    n = Number(g); p = 10;
  }
  if (n > MARCO_MAX) return { error: 'frame too large' };
  let llave = null;
  if (enmascarado) { if (buf.length < p + 4) return { falta: true }; llave = buf.subarray(p, p + 4); p += 4; }
  if (buf.length < p + n) return { falta: true };
  const carga = Buffer.from(buf.subarray(p, p + n));
  if (llave) for (let i = 0; i < n; i++) carga[i] ^= llave[i & 3];
  return { fin, opcode, enmascarado, carga, usado: p + n };
}

// Acumula bytes y entrega mensajes completos. Arma los fragmentados (opcode 0 = continuación)
// porque un marco partido en dos es legal aunque nosotros nunca lo mandemos.
export function lector({ onTexto, onPing, onPong, onCierre, onError, exigirMascara = false }) {
  let buf = Buffer.alloc(0);
  let partes = [];
  let total = 0;
  return (trozo) => {
    buf = buf.length ? Buffer.concat([buf, trozo]) : Buffer.from(trozo);
    for (;;) {
      const m = leerMarco(buf);
      if (m.falta) return;
      if (m.error) return onError?.(m.error);
      if (exigirMascara && !m.enmascarado && m.opcode !== 8) return onError?.('a frame from the client must be masked');
      buf = buf.subarray(m.usado);
      if (m.opcode === 8) { onCierre?.(m.carga); return; }
      if (m.opcode === 9) { onPing?.(m.carga); continue; }
      if (m.opcode === 10) { onPong?.(m.carga); continue; }
      if (m.opcode === 0 || m.opcode === 1 || m.opcode === 2) {
        total += m.carga.length;
        if (total > MARCO_MAX) { partes = []; total = 0; return onError?.('message too large'); }
        partes.push(m.carga);
        if (!m.fin) continue;
        const texto = Buffer.concat(partes).toString('utf8');
        partes = []; total = 0;
        onTexto?.(texto);
        continue;
      }
      return onError?.(`unsupported opcode ${m.opcode}`);
    }
  };
}

// ---------- registro de cables abiertos (la casa en Node, y las pruebas) ----------
// En el edge este papel lo hace un Durable Object por dirección; aquí es un Map. La interfaz es la
// misma a propósito: `abrir`, `timbrar`, `cuantos`. `timbrar` devuelve A CUÁNTOS les llegó, que es
// lo que deja medir «sonó una vez» en vez de creerle al log.
export function cablesEnMemoria() {
  const porLocal = new Map();
  return {
    registrar(local, enviar, cerrar) {
      const s = porLocal.get(local) || new Set();
      const cable = { enviar, cerrar };
      s.add(cable); porLocal.set(local, s);
      return () => { s.delete(cable); if (!s.size) porLocal.delete(local); };
    },
    cuantos(local) { return porLocal.get(local)?.size || 0; },
    async timbrar(local, aviso) {
      const s = porLocal.get(local);
      if (!s?.size) return 0;
      const texto = JSON.stringify(aviso);
      let n = 0;
      for (const c of [...s]) { try { c.enviar(texto); n++; } catch { /* un cable muerto no es un error de la casa */ } }
      return n;
    },
    cerrarTodos() { for (const s of porLocal.values()) for (const c of [...s]) { try { c.cerrar?.(); } catch { /* ya estaba */ } } porLocal.clear(); },
  };
}

// ---------- la casa en Node: atender el upgrade ----------
// Node entrega el upgrade como evento de socket, no como petición: por eso este camino existe
// aparte del de Workers. La autenticación es la MISMA (`_authenticate`), con la ruta exacta que
// firmó el cliente.
export async function atenderUpgrade({ estafeta, req, socket, head }) {
  const fallar = (status, razon) => {
    try { socket.write(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Bad Request'}\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(JSON.stringify({ reason: razon }))}\r\n\r\n${JSON.stringify({ reason: razon })}`); } catch { /* el socket ya se fue */ }
    socket.destroy();
    return { status, reason: razon };
  };
  const url = new URL(req.url, 'http://x');
  const local = rutaDeCable(url.pathname);
  if (!local) return fallar(400, 'this path does not open a cable');
  if (!esUpgrade(req.headers)) return fallar(400, 'a cable needs the websocket upgrade');
  const clave = req.headers['sec-websocket-key'];
  if (!clave) return fallar(400, 'a cable needs sec-websocket-key');

  let quien;
  try {
    quien = await estafeta._authenticate({ method: 'GET', path: url.pathname, query: url.searchParams, headers: req.headers, body: null }, url.pathname);
  } catch (e) { return fallar(Number.isInteger(e.status) ? e.status : 401, e.message); }
  if (quien.local !== local) return fallar(403, 'not your mailbox');

  socket.setNoDelay?.(true);
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${await aceptacion(clave)}\r\n\r\n`);

  const enviar = (texto) => socket.write(marco(texto));
  const cerrar = () => { try { socket.write(marco('', { opcode: 8 })); } catch { /* ya cerrado */ } socket.destroy(); };
  const quitar = estafeta.cables.registrar(local, enviar, cerrar);
  const alimentar = lector({
    exigirMascara: true,
    onPing: (c) => { try { socket.write(marco(c, { opcode: 10 })); } catch { /* ya cerrado */ } },
    onCierre: () => { quitar(); socket.destroy(); },
    onError: () => { quitar(); socket.destroy(); },
    // El cable es de una sola mano: lo único que se le contesta al cliente es su latido. Nada de
    // lo que mande por aquí manda nada — las órdenes van por la puerta autenticada de siempre.
    onTexto: (t) => { if (t === LATIDO) { try { socket.write(marco(LATIDO)); } catch { /* ya cerrado */ } } },
  });
  if (head?.length) alimentar(head);
  socket.on('data', alimentar);
  socket.on('close', quitar);
  socket.on('error', quitar);
  return { status: 101, local };
}

// ---------- el cliente: abrir el cable y sostenerlo ----------
// Sin dependencias: `node:tls` o `node:net` según el esquema. No hay servidor de este lado, no hay
// puerto abierto y no hay nada que el router tenga que dejar entrar.
export async function conectarCable({ url, authorization, onTimbre, onAbierto, onCierre, onError, latidoMs = LATIDO_MS }) {
  const u = new URL(url);
  const seguro = u.protocol === 'wss:' || u.protocol === 'https:';
  const mod = seguro ? await import('node:tls') : await import('node:net');
  const clave = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const esperado = await aceptacion(clave);
  const socket = seguro
    ? mod.connect({ host: u.hostname, port: Number(u.port) || 443, servername: u.hostname })
    : mod.connect({ host: u.hostname, port: Number(u.port) || 80 });

  let abierto = false;
  let cabecera = Buffer.alloc(0);
  let latido = null;
  const cerrar = () => { clearInterval(latido); try { socket.write(marco('', { opcode: 8, mask: true })); } catch { /* ya cerrado */ } socket.destroy(); };

  const alimentar = lector({
    onTexto: (t) => { if (t === LATIDO) return; let a; try { a = JSON.parse(t); } catch { return; } if (a?.ring) onTimbre?.(a.ring); },
    onPing: (c) => { try { socket.write(marco(c, { opcode: 10, mask: true })); } catch { /* ya cerrado */ } },
    onCierre: () => { clearInterval(latido); socket.destroy(); onCierre?.('the house closed the cable'); },
    onError: (e) => { clearInterval(latido); socket.destroy(); onError?.(e); },
  });

  socket.on('data', (trozo) => {
    if (abierto) return alimentar(trozo);
    cabecera = Buffer.concat([cabecera, trozo]);
    const fin = cabecera.indexOf('\r\n\r\n');
    if (fin < 0) { if (cabecera.length > MARCO_MAX) { socket.destroy(); onError?.('the answer to the handshake has no end'); } return; }
    const texto = cabecera.subarray(0, fin).toString('utf8');
    const resto = cabecera.subarray(fin + 4);
    const status = Number(/^HTTP\/1\.1 (\d+)/.exec(texto)?.[1] || 0);
    if (status !== 101) { socket.destroy(); return onError?.(`the house refused the cable (${status || 'no status'}): ${texto.split('\r\n')[0] || ''}`); }
    const acc = /sec-websocket-accept:\s*(\S+)/i.exec(texto)?.[1];
    if (acc !== esperado) { socket.destroy(); return onError?.('the answer is not a websocket: the accept key does not match'); }
    abierto = true;
    // EL LATIDO VA COMO TEXTO, no como ping de protocolo: así la casa lo contesta sola
    // (`setWebSocketAutoResponse`, documentado) SIN despertar al objeto que hiberna, que es
    // exactamente lo que hace que un cable quieto no cueste nada.
    latido = setInterval(() => { try { socket.write(marco(LATIDO, { mask: true })); } catch { /* ya cerrado */ } }, latidoMs);
    latido.unref?.();
    onAbierto?.();
    if (resto.length) alimentar(resto);
  });
  socket.on('error', (e) => { clearInterval(latido); onError?.(e.message); });
  socket.on('close', () => { clearInterval(latido); if (abierto) onCierre?.('the cable went down'); });

  const pedido = [
    `GET ${u.pathname} HTTP/1.1`,
    `host: ${u.host}`,
    'upgrade: websocket',
    'connection: Upgrade',
    `sec-websocket-key: ${clave}`,
    'sec-websocket-version: 13',
    ...(authorization ? [`authorization: ${authorization}`] : []),
    '', '',
  ].join('\r\n');
  await new Promise((r, j) => { socket.once('error', j); socket.once(seguro ? 'secureConnect' : 'connect', r); });
  socket.removeAllListeners('error');
  socket.on('error', (e) => { clearInterval(latido); onError?.(e.message); });
  socket.setNoDelay?.(true);
  socket.write(pedido);
  return { socket, cerrar, get abierto() { return abierto; } };
}
