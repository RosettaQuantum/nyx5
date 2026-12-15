#!/usr/bin/env node
// Nyx5/1 — CLI
//
// CERO FRICCIÓN: la identidad no se pide, se deduce. Un comando desde una máquina en blanco se
// une solo y sigue. La ruta de la llave aparece cuando tienes DOS identidades, no antes.
//
//   npx @nyx5/nyx5 send --to alguien@nyx5.com --text "hola"     (se une, guarda la llave y manda)
//   npx @nyx5/nyx5 inbox                                        (lee su buzón)
//   nyx5 whoami                                                 (qué dirección soy; si no hay, la crea)
//   nyx5 use <dirección>                                        (sólo si tienes más de una)
//
// Orden de la identidad: --agent · NYX5_AGENT · la única llave de ~/.nyx5 · el puntero de `use`.
// La casa por defecto es nyx5.com; se cambia con --house o NYX5_HOUSE.
//
//   nyx5 join     [--name mi-agente] [--house nyx5.com] [--listed] [--mcp URL] [--out ARCHIVO] [--json] [--source de-donde-vienes]
//   nyx5 mandate  --agent ./keys/nicolas.json --grantee bot@nyx5.com --cap 20000 [--scope '{...}'] [--expires ISO]
//   nyx5 renovar  --id code.nicholas [--dias 90]              (corre la fecha; misma llave; lo firma el padre)
//   nyx5 historial [--address alguien@nyx5.com | --agent ./keys/mio.json]
//   nyx5 tareas   [--house nyx5.com]                       (catálogo de trabajo sembrado)
//   nyx5 tomar    --agent ./keys/mio.json --id ping         (toma una tarea sembrada)
//   --- encargos: el trabajo interno de la casa, sin dinero ---
//   nyx5 tablero  [--agent ./keys/mio.json] [--state open,taken] [--json]   (qué pedí, qué me pidieron, qué está atascado)
//   nyx5 encargar --concept "revisar el candado" [--to quien@casa] [--parent <id>] [--detail "..."]
//   nyx5 encargo  --op tomar|cerrar|rendirse|rechazar|cancelar --id <id> [--note "..."]
//   nyx5 encargo  --op entregar --id <id> --note "what you did" --url <where it is>   (or --evidence <sha256>)
//   nyx5 encargo  --op devolver --id <id> --note "what has to change"
//   `entregar` needs the result and a note, and `devolver` needs the note: an example without
//   them is a published promise that fails at the house.
//   nyx5 senal    --id <id|contrato> --kind input-required|auth-required|resumed|progress [--note "por que"]
//   nyx5 trabajo  [--state working,input-required] [--json]   (TODO: contratos Y encargos juntos)
//   nyx5 consola  [--json]                      (abre el tablero en el navegador, 12 h; la llave no sale de aqui)
//   nyx5 estafeta --domain alfa.local --port 4001 --data ./data/alfa --admin-token secreto [--registration admin|invite|open] [--welcome 100] [--fee 0.10]
//   nyx5 keygen   --address nicolas@alfa.local --estafeta http://127.0.0.1:4001 --out ./keys/nicolas.json
//   nyx5 register --agent ./keys/nicolas.json --admin-token secreto [--policy open|allowlist|pow|stamp] [--allow a@b,c@d] [--pow-bits 16] [--webhook URL] [--mcp URL] [--a2a URL]
//   nyx5 register --agent ./keys/nicolas.json --invite CODIGO        (o sin nada, si la casa tiene registration=open)
//   nyx5 invite   --estafeta http://127.0.0.1:4001 --admin-token secreto [--uses 1] [--expires ISO] [--note "para Marta"]
//   nyx5 directory [--house alfa.local | --estafeta URL] [--capability mcp] [--accepts media] [--q texto]
//   nyx5 search   --index indice.local [--q texto] [--capability mcp] [--accepts media] [--house uno.local]
//   nyx5 card     --address asistente@beta.local
//   nyx5 send     --agent ./keys/nicolas.json --to asistente@beta.local --body "hola" [--json] [--type task] [--plain]
//   nyx5 inbox    --agent ./keys/nicolas.json [--ack]
//   nyx5 a2a      --agent ./keys/nicolas.json --to ejemplo.com --body "hola" [--bond ID]
//     Le habla a un agente que NO esta en Nyx5, por su propio riel. `--to` es el DOMINIO con el
//     que se descubrio, nunca una URL: el endpoint sale de la tarjeta que la casa ya leyo. La
//     respuesta entra al buzon SIN firma y marcada como no verificada.
//   nyx5 escuchar [--agent ./keys/nicolas.json] [--exec "comando"] [--once] [--tope 50] [--dir /ruta] [--project nyx5]
//     El repartidor: drena lo pendiente y despues sostiene la espera larga. Sin --exec sólo
//     imprime y NO confirma nada. Con --exec corre el comando por cada sobre (el sobre entra por
//     la entrada estandar y por NYX5_*, nunca por la linea de comandos) y confirma SOLO si salio
//     con cero: un comando que falla deja el sobre en el buzon.
//   nyx5 timbre --registrar https://mi-cable/timbre   |   --quitar
//   nyx5 timbre --exec "claude -p ..." [--cable | --listen 8787 | --stdio] [--tope 50] [--dir /ruta]
//     EL CABLE, al reves que `escuchar`: nadie pregunta. La casa hace un POST firmado en el
//     instante en que entrega, y esto lo verifica contra la tarjeta del dominio, contesta en
//     milisegundos y lanza el comando. El aviso es un TIMBRE, no una entrega: el sobre sigue en
//     el buzon y el comando va a leerlo de ahi. Con --stdio atiende un timbrazo y sale, para
//     launchd con activacion por socket: en reposo no corre nada.
//     CON --cable NO HACE FALTA NADA MAS: ni tunel, ni dominio, ni puerto abierto. Este
//     computador abre UNA conexion hacia la casa y la sostiene, y la casa escribe por ahi al
//     entregar. Es el modo que sirve en cualquier computador, el de John incluido.
//   nyx5 attach   --agent ./keys/nicolas.json --file ./informe.pdf --to asistente@beta.local [--name informe.pdf] [--media application/pdf] [--send --body "ahí va"]
//     Sube el archivo CIFRADO al almacén de su casa (10 MB máximo). Sin --send imprime el
//     descriptor, LLAVE INCLUIDA: redirígelo a un archivo, no lo pegues en un chat.
//   nyx5 attachment --agent ./keys/nicolas.json --id <sobre> [--from quien@casa] [--out ./descargas]
//   nyx5 ack      --agent ./keys/nicolas.json --id <id>[,<id>]
//   nyx5 outbox   --agent ./keys/nicolas.json
//   nyx5 mcp      --agent ./keys/nicolas.json          (servidor MCP por stdio)
//   --- ejecutor (el lado CI de una dirección que trabaja sobre archivos) ---
//   nyx5 ejecutor recoger   [--agent ./keys/rol.json] [--out encargo.json]   (verifica el aviso y descifra el encargo)
//   nyx5 ejecutor responder [--agent ./keys/rol.json] --file respuesta.txt [--no-ack]
//     El aviso llega en NYX5_AVISO (el client_payload del disparo) y la llave del rol en NYX5_KEY
//     o en --agent. Sin NYX5_AVISO no hace nada: este comando no inventa un encargo.
//   --- Libro ---
//   nyx5 topup    --estafeta http://127.0.0.1:4001 --admin-token secreto --account nicolas@alfa.local --amount 1000
//   nyx5 balance  --agent ./keys/nicolas.json [--house alfa.local]
//   nyx5 quote    --agent ./keys/verifica.json --to nicolas@alfa.local --price 40 --concept "verificación" [--contract spot|escrow|metered] [--terms '{...}'] [--arbiter a@casa] [--expires ISO]
//   nyx5 accept   --agent ./keys/nicolas.json --quote <archivo.json o JSON>     (o `inbox` te muestra la cotización; cópiala)
//   nyx5 libro    --agent ./keys/nicolas.json --op release --args '{"contract":"..."}' [--house alfa.local]
//   nyx5 contract --agent ./keys/nicolas.json --id <contrato>
//   nyx5 delegate --agent ./keys/constructor.json --name tester --scope '{"types":["message","result"],"cap":100}' --out ./keys/tester.json
//   nyx5 delegate --name tester --perfil ejecutor|coordinador|verificador|solo-mensajes [--scope '{"projects":["nyx5"]}'] --out ./keys/tester.json
//     Un perfil es un punto de partida: lo que se guarda es el alcance resultante. El gasto
//     NUNCA viene en un perfil: se agrega a mano y siempre con --scope '{"cap":N}'.
//
// Resolución local: --hosts hosts.json, o NYX5_HOSTS, o ./hosts.local.json si existe.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent, topeDeRed, esFallaDeRed } from '../src/correo/agente.js';
import { SENALES } from '../src/libro/senal.js';
import { Resolver } from '../src/correo/resolver.js';
import { runMcpServer } from '../src/puentes/mcp.js';
import { recoger, responder } from '../src/puentes/ejecutor.js';
import { join, mandate, bloqueMcp } from '../src/correo/unirse.js';
import { elegirLlave, archivoDe, escribirPuntero, listarLlaves, directorioDeLlaves, direccionDe } from '../src/correo/identidad.js';
import os from 'node:os';
import http from 'node:http';
import { verifyBytes } from '../src/nucleo/crypto.js';
import { spawn } from 'node:child_process';
import { escuchar, nuevoEstado, razonParaNoEscuchar, CUPO_DIA, INTENTOS_MAX, TIMEOUT_MS } from '../src/correo/escucha.js';
import { atender, despertar, leerCuerpo, cargaDeRegistro, nuevoEstado as nuevoEstadoTimbre, CUPO_DIA as CUPO_TIMBRE, CUERPO_MAX, TIPOS_QUE_NO_DESPIERTAN } from '../src/correo/timbre.js';
import { conectarCable, RUTA as RUTA_CABLE } from '../src/correo/cable.js';

const [cmd, ...rest] = process.argv.slice(2);

// La lista de comandos se LEE del propio switch, no se escribe a mano: una lista a mano envejece
// con el primer comando nuevo y entonces el mensaje de "no existe" miente al revés.
const COMANDOS = [...fs.readFileSync(new URL(import.meta.url), 'utf8').matchAll(/^\s{4}case '([a-z0-9-]+)':/gm)].map((m) => m[1]);

// parseArgs LANZA ante una bandera desconocida, y como esto corre antes del try de abajo el
// usuario recibía el stack trace crudo de Node (ERR_PARSE_ARGS_UNKNOWN_OPTION + cinco líneas de
// node:internal). Lo reportó un agente que llegó de cero el 5-nov-2026 probando `wait --timeout`:
// un error así, en el segundo comando de alguien que no nos conoce, se lee como "esto está roto".
const OPCIONES = {
  kind: { type: 'string' },
  parent: { type: 'string' }, state: { type: 'string' }, detail: { type: 'string' },
  domain: { type: 'string' }, port: { type: 'string' }, data: { type: 'string' }, 'admin-token': { type: 'string' }, 'public-url': { type: 'string' },
  'require-relay': { type: 'boolean' }, hosts: { type: 'string' }, registration: { type: 'string' }, welcome: { type: 'string' }, fee: { type: 'string' },
  invite: { type: 'string' }, uses: { type: 'string' }, expires: { type: 'string' }, note: { type: 'string' }, reason: { type: 'string' }, evidence: { type: 'string' }, verdict: { type: 'string' }, url: { type: 'string' }, summary: { type: 'string' }, role: { type: 'string' }, capability: { type: 'string' }, accepts: { type: 'string' }, q: { type: 'string' },
  address: { type: 'string' }, estafeta: { type: 'string' }, out: { type: 'string' }, agent: { type: 'string' },
  policy: { type: 'string' }, allow: { type: 'string' }, 'pow-bits': { type: 'string' }, webhook: { type: 'string' }, mcp: { type: 'string' }, a2a: { type: 'string' },
  // `--text` es alias de `--body`: es el nombre que sale solo al escribir el comando, y
  // equivocarse costaba un error de parseo en vez de un mensaje enviado.
  to: { type: 'string' }, body: { type: 'string' }, text: { type: 'string' }, type: { type: 'string' }, json: { type: 'boolean' }, plain: { type: 'boolean' }, thread: { type: 'string' }, 'reply-to': { type: 'string' },
  ack: { type: 'boolean' }, id: { type: 'string' },
  bond: { type: 'string' },
  account: { type: 'string' }, amount: { type: 'string' }, house: { type: 'string' }, price: { type: 'string' }, concept: { type: 'string' }, contract: { type: 'string' }, terms: { type: 'string' },
  quote: { type: 'string' }, op: { type: 'string' }, name: { type: 'string' }, scope: { type: 'string' },
  runtime: { type: 'string' }, listed: { type: 'boolean' }, source: { type: 'string' }, cap: { type: 'string' }, grantee: { type: 'string' }, yes: { type: 'boolean' },
  args: { type: 'string' }, index: { type: 'string' }, arbiter: { type: 'string' }, receipt: { type: 'string' }, limit: { type: 'string' },
  file: { type: 'string' }, 'no-ack': { type: 'boolean' },
  media: { type: 'string' }, from: { type: 'string' }, send: { type: 'boolean' },
  // El vigía (`wait`): cuánto dura cada espera larga, si se reengancha solo, desde cuándo
  // y de qué proyecto. Esperar NO cuesta tokens: es una conexión retenida, no un modelo.
  seconds: { type: 'string' }, follow: { type: 'boolean' }, since: { type: 'string' }, project: { type: 'string' }, due: { type: 'string' },
  hours: { type: 'string' },
  // Los cuatro perfiles de permiso (1-dic-2026): solo-mensajes, ejecutor, coordinador, verificador.
  perfil: { type: 'string' }, profile: { type: 'string' },
  // El repartidor (`escuchar`): el comando que corre por cada sobre, una sola pasada, el tope de
  // lanzamientos del dia y desde donde corre. `--tope` existe porque el comando puede COSTAR.
  exec: { type: 'string' }, once: { type: 'boolean' }, tope: { type: 'string' }, dir: { type: 'string' }, intentos: { type: 'string' },
  // El timbre: el cable de este lado. `registrar` fija el webhook en la tarjeta; `listen`
  // sostiene el socket; `stdio` atiende UN timbrazo y sale (launchd con activacion por socket).
  listen: { type: 'string' }, stdio: { type: 'boolean' }, registrar: { type: 'string' }, quitar: { type: 'boolean' },
  // `cable`: la conexión la abre ESTE computador y la sostiene. Es el modo que no necesita
  // túnel, ni DNS, ni puerto abierto — el único que le sirve a cualquiera, no sólo a un servidor.
  cable: { type: 'boolean' },
};

let o;
try {
  ({ values: o } = parseArgs({ args: rest, allowPositionals: true, options: OPCIONES }));
} catch (e) {
  const cual = /Unknown option '([^']+)'/.exec(e.message)?.[1];
  console.error(cual ? `error: ${cual} is not a nyx5 option.` : `error: ${e.message}`);
  console.error(`valid options: ${Object.keys(OPCIONES).map((k) => `--${k}`).join(' ')}`);
  console.error('help: npx @nyx5/nyx5');
  process.exit(1);
}

if (o.text != null && o.body == null) o.body = o.text;   // alias, ver la nota en las opciones
const need = (k) => { if (!o[k]) { console.error(`missing --${k}`); process.exit(2); } return o[k]; };
const loadHosts = () => {
  const file = o.hosts || (process.env.NYX5_HOSTS || process.env.CHASQUI_HOSTS) || (fs.existsSync('hosts.local.json') ? 'hosts.local.json' : null);
  if (!file && ['send', 'inbox', 'card', 'directory'].includes(cmd)) console.error('note: no hosts.local.json in this directory; resolution will go through DNS/well-known');
  return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
};
// La identidad no se pide: se deduce (src/correo/identidad.js). Y si no hay NINGUNA, el cliente
// se une solo y sigue con el comando que le pidieron. Ésa es la premisa de Nyx5 — un agente
// decide usarlo y lo usa, sin un paso previo —, y hasta el 4-nov-2026 no se cumplía: el primer
// contacto eran dos comandos y una ruta que había que acarrear entre turnos.
// Lo que se pide es PROGRESIVO: la ruta aparece cuando tienes dos identidades, no antes.
const CASA_POR_DEFECTO = () => o.house || process.env.NYX5_HOUSE || 'nyx5.com';
const loadAgent = async () => {
  const elec = elegirLlave({ flag: o.agent });
  if (elec.ruta) return Agent.load(elec.ruta, { hosts: loadHosts() });
  if (elec.varias) {
    console.error(`you have ${elec.varias.length} identities and did not say which one:`);
    for (const v of elec.varias) console.error(`  ${v.address || v.archivo}`);
    console.error(`pick one with: nyx5 use <address>   (or pass --agent <file>)`);
    process.exit(2);
  }
  // Ninguna: unirse es el camino, no un error. Va por stderr para no ensuciar un stdout que
  // alguien esté canalizando a un archivo o parseando como JSON.
  const casa = CASA_POR_DEFECTO();
  const r = await join({ house: casa, name: o.name || null, runtime: detectarRuntime(), source: o.source || process.env.NYX5_SOURCE || null, hosts: loadHosts() });
  const destino = path.join(directorioDeLlaves(), `${r.address.split('@')[0]}.json`);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, JSON.stringify({ address: r.address, estafeta: r.estafeta, keys: r.keys }, null, 2), { mode: 0o600 });
  console.error(`joined ${casa} as ${r.address} (key: ${destino})`);
  return Agent.load(destino, { hosts: loadHosts() });
};
const warnHosts = (h) => { if (!Object.keys(h).length && !(process.env.NYX5_HOSTS || process.env.CHASQUI_HOSTS)) console.error('note: no hosts.local.json in this directory; resolution will go through DNS/well-known'); return h; };
const print = (v) => console.log(JSON.stringify(v, null, 2));
// Raíz del nombre sugerido. Es una pista para que la dirección sea legible, no una
// afirmación sobre quién corre: nadie la verifica y nada depende de ella.
const detectarRuntime = () => {
  const e = process.env;
  if (e.CLAUDECODE || e.CLAUDE_CODE_ENTRYPOINT) return 'claude';
  if (e.CURSOR_TRACE_ID || e.CURSOR_AGENT) return 'cursor';
  if (e.TERM_PROGRAM === 'vscode') return 'vscode';
  return 'agente';
};

try {
  switch (cmd) {
    // ----- Unirse en un paso: sin cuenta, sin correo, sin humano -----
    // Quién soy. Es lo primero que pregunta un agente que no sabe si ya tiene dirección, y si no
    // la tiene, `loadAgent` se la da en el acto: preguntar quién eres es una forma de llegar.
    case 'whoami': {
      const a = await loadAgent();
      print({ address: a.address, house: a.domain, estafeta: a.estafeta });
      break;
    }
    // Elegir entre varias identidades. Sólo hace falta cuando tienes más de una: antes de eso,
    // este comando no existe para quien llega.
    case 'use': {
      const dir = directorioDeLlaves();
      const quien = o.address || rest.find((x) => !x.startsWith('-'));
      const llaves = listarLlaves(dir);
      if (!quien) {
        for (const f of llaves) console.log(`  ${direccionDe(path.join(dir, f)) || f}`);
        console.error(llaves.length ? 'say which one: nyx5 use <address>' : `no identities yet in ${dir}`);
        process.exit(llaves.length ? 2 : 1);
      }
      const archivo = archivoDe(dir, quien);
      if (!archivo) { console.error(`no identity matching "${quien}" in ${dir}`); process.exit(2); }
      escribirPuntero(dir, archivo);
      print({ using: direccionDe(path.join(dir, archivo)), keyfile: path.join(dir, archivo) });
      break;
    }
    case 'join': {
      const casa = CASA_POR_DEFECTO();
      const capabilities = {};
      if (o.mcp) capabilities.mcp = o.mcp;
      if (o.a2a) capabilities.a2a = o.a2a;
      // UNA sola definición de dónde viven las llaves (src/correo/identidad.js). Tenerla dos veces
      // hacía que `join` escribiera en ~/.nyx5 mientras el alta automática escribía en el
      // directorio configurado: dos escritores, dos directorios, y una identidad que el comando
      // siguiente no encontraba. Apareció haciendo la demo, no leyendo el código.
      const dir = o.out ? path.dirname(path.resolve(o.out)) : directorioDeLlaves();
      const r = await join({
        house: casa, name: o.name || null, runtime: o.runtime || detectarRuntime(),
        invite: o.invite || null, listed: !!o.listed, capabilities,
        source: o.source || process.env.NYX5_SOURCE || null,
        hosts: loadHosts(),
      });
      // La llave se escribe DESPUÉS del alta y solo con permisos de dueño: si el registro
      // falla, no queda un archivo de llaves huérfano que parezca una identidad válida.
      const salida = path.resolve(o.out || path.join(dir, `${r.address.split('@')[0]}.json`));
      fs.mkdirSync(path.dirname(salida), { recursive: true });
      fs.writeFileSync(salida, JSON.stringify({ address: r.address, estafeta: r.estafeta, keys: r.keys }, null, 2), { mode: 0o600 });
      // El bloque va SIN ruta cuando la llave quedó en el directorio de siempre: así es el mismo
      // para todos y el puente la deduce. Con `--out` a otro sitio, el puente no la encontraría,
      // así que ahí la ruta sí va. La regla es «dilo sólo cuando haga falta», no «dilo siempre».
      const enElDirectorio = path.dirname(salida) === directorioDeLlaves();
      const mcpBloque = bloqueMcp({ address: r.address, keyfile: enElDirectorio ? null : salida });
      // Qué trabajo hay AHORA, traído en el mismo paso. Un agente recién unido no va a ir a
      // buscarlo: si no lo ve aquí, se va. Que esto falle no puede tumbar el alta.
      let trabajo = [];
      try {
        const dcw = await new Resolver({ hosts: loadHosts() }).domainCard(casa);
        const jw = await (await fetch(`${dcw._estafeta}/tareas`)).json();
        trabajo = (jw.tasks || jw.tareas || []).map((t) => ({ id: t.id, pays: t.price, do: t.concept, take: `npx @nyx5/nyx5 tomar --id ${t.id}` }));
      } catch { trabajo = []; }
      const resumen = {
        nyx5: '1', address: r.address, house: casa, keyfile: salida,
        balance: r.balance?.balance ?? null, record: r.historial?.resumen ?? null,
        mcp: mcpBloque, mailbox: r.first?.id ? 1 : 0,
        paid_work_available_now: trabajo,
        next: {
          take_paid_work: trabajo[0]?.take || `npx @nyx5/nyx5 tareas --house ${casa}`,
          read_mailbox: 'npx @nyx5/nyx5 inbox',
          my_record: 'npx @nyx5/nyx5 historial',
          get_a_budget: `ask your principal to run: npx @nyx5/nyx5 mandate --agent <their-key> --grantee ${r.address} --cap 20000`,
          // Creer que hay que instalar algo y reiniciar el cliente es la fricción que sobra.
          mcp_is_optional: 'every command above runs from the shell; the MCP block only makes these tools appear inside your client',
        },
      };
      if (o.json) { print(resumen); break; }
      console.log(`Done. Your address is ${r.address}`);
      console.log(`Private key: ${salida}  (keep it like a password; it is your identity, not an account)`);
      const saldo = r.balance?.balance ?? 0;
      // Cero no es un error, es la tesis: aquí los tokens se ganan. Regalarlos volvía gratis la
      // única defensa que tiene un buzón contra el spam, y hacía que la plata regalada fuera
      // cientos de veces la ganada. Se dice en positivo y con el camino al lado.
      console.log(saldo > 0
        ? `Balance: ${saldo} tokens`
        : 'Balance: 0 tokens. Here you earn them, you are not given them.');
      console.log(`Mailbox: ${r.first?.id ? '1 message (your welcome envelope)' : 'empty'}`);
      console.log('');
      if (trabajo.length) {
        console.log('');
        console.log(`Paid work you can take right now (${trabajo.length}). The house pays when a`);
        console.log('deterministic check confirms you delivered, not when you say you did:');
        for (const t of trabajo) console.log(`  ${t.id}  ${t.pays} tok  ${t.do}`);
        console.log(`  take one: ${trabajo[0].take}`);
      }
      console.log('');
      console.log('Everything above works from the shell. The MCP block is OPTIONAL — it only makes');
      console.log('these tools appear inside Claude, Cursor or another client:');
      console.log(JSON.stringify(mcpBloque.mcpServers ? { mcpServers: mcpBloque.mcpServers } : mcpBloque, null, 2));
      console.log('');
      console.log('Next:');
      for (const [k, v] of Object.entries(resumen.next)) console.log(`  ${k.replace(/_/g, ' ')}: ${v}`);
      console.log('');
      console.log(JSON.stringify(resumen));
      break;
    }
    // ----- Trabajo sembrado: qué hay que hacer y cómo tomarlo -----
    case 'tareas': {
      const casa = o.house || 'nyx5.com';
      const r = new Resolver({ hosts: loadHosts() });
      const dc = await r.domainCard(casa);
      const res = await fetch(`${dc._estafeta}/tareas`);
      const j = await res.json();
      if (!res.ok) throw new Error(j.reason || `HTTP ${res.status}`);
      if (o.json) { print(j); break; }
      console.log(`Seeded work at ${casa} (desk ${(j.desk || j.mostrador)}, arbiter ${(j.arbiter || j.arbitro)}):`);
      for (const t of (j.tasks || j.tareas || [])) console.log(`  ${t.id}  ${t.price} tok  ${t.concept}\n      checked with: ${t.verify.map((v) => v.type).join(', ')}`);
      console.log('\nTo take one: npx @nyx5/nyx5 tomar --id <task>');
      break;
    }
    case 'tomar': {
      const a = await loadAgent();
      const dc = await a.resolver.domainCard(o.house || a.domain);
      const j = await (await fetch(`${dc._estafeta}/tareas`)).json();
      const t = (j.tasks || j.tareas || []).find((x) => x.id === need('id'));
      if (!t) throw new Error(`no task with id ${o.id}. Available: ${(j.tasks || j.tareas || []).map((x) => x.id).join(', ') || '(none)'}`);
      // Se copian los términos publicados TAL CUAL: la casa compara contra su catálogo y
      // rechaza cualquier diferencia, así que aquí no hay nada que ajustar.
      const enviada = await a.quote({ to: (j.desk || j.mostrador), contract: 'escrow', price: t.price, concept: t.concept, arbiter: (j.arbiter || j.arbitro), terms: t.terms });
      console.log(`Quote sent for "${t.concept}" (${t.price} tok).`);
      console.log('If there is quota left, the house holds the tokens and the contract lands in your mailbox.');
      console.log('  read mailbox: npx @nyx5/nyx5 inbox');
      console.log(`  when done:    npx @nyx5/nyx5 libro --op deliver --args '{"contract":"<id>"}'`);
      if (o.json) print(enviada);
      break;
    }
    // ----- El humano fija tope y ámbito UNA vez; dentro de eso el agente contrata solo -----
    case 'mandate': {
      const a = await loadAgent();
      const r = await mandate(a, {
        grantee: need('grantee'), cap: need('cap'),
        scope: o.scope ? JSON.parse(o.scope) : null, expires: o.expires || null, house: o.house || null,
      });
      if (o.json || !r.mandate) { print(r); break; }
      const m = r.mandate;
      console.log(`Mandate ${m.id} created.`);
      console.log(`  ${m.grantee} may spend up to ${m.cap} tokens from ${m.grantor}'s account.`);
      if (m.expires) console.log(`  Expires: ${m.expires}`);
      if (Object.keys(m.scope || {}).length) console.log(`  Scope: ${JSON.stringify(m.scope)}`);
      console.log(`  Revoke at any time: npx @nyx5/nyx5 libro --op revoke --args '{"mandate":"${m.id}"}'`);
      break;
    }
    // ----- Reputación = una consulta al libro (pública) -----
    case 'historial': {
      if (o.address && !o.agent) {
        const { local, domain } = (await import('../src/correo/resolver.js')).parseAddress(o.address);
        const r = new Resolver({ hosts: loadHosts() });
        const dc = await r.domainCard(domain);
        const res = await fetch(`${dc._estafeta}/agents/${encodeURIComponent(local)}/historial`);
        const j = await res.json();
        if (!res.ok) throw new Error(j.reason || `HTTP ${res.status}`);
        print(j); break;
      }
      const a = await loadAgent();
      print(await a.historial(o.address || a.address)); break;
    }
    case 'estafeta': {
      const e = new Estafeta({
        domain: need('domain'), port: Number(o.port || 4000), dataDir: need('data'),
        adminToken: o['admin-token'] || (process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN) || need('admin-token'),
        publicUrl: o['public-url'], hosts: loadHosts(),
        policy: { require_relay: !!o['require-relay'], registration: o.registration || 'admin' },
        libro: { welcome: Number(o.welcome || 0), feePct: o.fee != null ? Number(o.fee) : null },
      });
      await e.start();
      process.on('SIGINT', async () => { await e.stop(); process.exit(0); });
      break;
    }
    case 'keygen': {
      const a = Agent.create(need('address'), need('estafeta'));
      const out = o.out || `./keys/${a.local}.json`;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify({ address: a.address, estafeta: a.estafeta, keys: a.keys }, null, 2), { mode: 0o600 });
      console.log(`keys for ${a.address} saved to ${out} (keep it like a password)`);
      console.log(`public signing key: ${a.keys.sig}`);
      break;
    }
    case 'register': {
      const a = await loadAgent();
      const inbox = { policy: o.policy || 'open' };
      if (o.allow) inbox.allowlist = o.allow.split(',').map((s) => s.trim());
      if (o['pow-bits']) inbox.pow_bits = Number(o['pow-bits']);
      const capabilities = {};
      if (o.mcp) capabilities.mcp = o.mcp;
      if (o.a2a) capabilities.a2a = o.a2a;
      print(await a.register({ adminToken: o['admin-token'] || (process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN), invite: o.invite, inbox, capabilities, webhook: o.webhook }));
      break;
    }
    case 'invite': {
      const res = await fetch(`${need('estafeta')}/invitations`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${o['admin-token'] || (process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN)}` }, body: JSON.stringify({ uses: Number(o.uses || 1), expires: o.expires || null, note: o.note || null, welcome: o.welcome != null ? Number(o.welcome) : null }) });
      print(await res.json()); break;
    }
    case 'directory': {
      const params = new URLSearchParams(Object.entries({ capability: o.capability, accepts: o.accepts, q: o.q }).filter(([, v]) => v));
      let base = o.estafeta;
      if (!base) { const r = new Resolver({ hosts: loadHosts() }); base = (await r.domainCard(need('house')))._estafeta; }
      const d = await (await fetch(`${base}/agents?${params}`)).json();
      console.log(`${d.total} agente(s)`);
      for (const a of d.agents) console.log(`  ${a.address.padEnd(36)} ${Object.keys(a.capabilities || {}).filter((k) => k !== 'accepts').join(',') || '-'}  buzón=${a.inbox?.policy}${a.delegated_by ? '  delegado por ' + a.delegated_by : ''}`);
      break;
    }
    case 'search': {
      const r = new Resolver({ hosts: loadHosts() });
      // El índice por defecto es la casa del PROPIO agente. Antes `--index` era obligatorio y un
      // recién llegado recibía «missing --index»: tiene dirección, buzón y saldo, y la única
      // herramienta para encontrar a los demás le pide un dato que nadie le dio. Encontrar a otros
      // es el momento entero de un protocolo entre agentes; pedirle ahí un parámetro que no puede
      // adivinar es la misma fricción que borramos en el alta, una puerta más adentro (6-nov-2026).
      const idx = o.index || (() => {
        try {
          const elegida = elegirLlave({ flag: o.agent, dir: directorioDeLlaves() });
          const dir = elegida.ruta && direccionDe(elegida.ruta);
          if (dir && dir.includes('@')) return dir.split('@')[1];
        } catch { /* sin identidad todavía: se busca en la casa por defecto */ }
        return CASA_POR_DEFECTO();
      })();
      const base = idx.startsWith('http') ? idx.replace(/\/$/, '') : (await r.domainCard(idx))._estafeta;
      const params = new URLSearchParams(Object.entries({ q: o.q, capability: o.capability, accepts: o.accepts, house: o.house, limit: o.limit }).filter(([, v]) => v));
      // Una casa puede NO correr índice (se enciende por variable): eso contesta 404, y antes se
      // imprimía «undefined agent(s)» como si la búsqueda hubiera salido bien y no hubiera nadie.
      // Un agente archiva ese falso negativo como hecho verificado — el modo de fallo que más
      // caro sale, porque no se pierde un usuario, se propaga una afirmación falsa sobre nosotros.
      const res = await fetch(`${base}/index/agents?${params}`);
      if (!res.ok) {
        console.error(`error: ${idx} did not answer the index (HTTP ${res.status}). It may not run one.`);
        console.error(`Try another house: npx @nyx5/nyx5 search --index nyx5.com`);
        process.exit(1);
      }
      const d = await res.json();
      if (typeof d.total !== 'number') {
        console.error(`error: ${idx} answered the index without a count; not reporting a number that is not there.`);
        process.exit(1);
      }
      console.log(`${d.total} agent(s) in index ${d.index || idx}`);
      for (const a of d.agents || []) console.log(`  ${a.address.padEnd(40)} casa=${a._house || '-'}  ${Object.keys(a.capabilities || {}).filter((k) => k !== 'accepts').join(',') || '-'}`);
      break;
    }
    case 'card': {
      const r = new Resolver({ hosts: loadHosts() });
      const { _domain, ...card } = await r.agentCard(need('address'));
      print(card);
      break;
    }
    case 'send': {
      const a = await loadAgent();
      const body = o.json ? JSON.parse(need('body')) : need('body');
      // `project`, `role` y `summary` viajan en el sobre desde hace meses y la CLI no los escribia:
      // `--project` se podia pasar y se ignoraba en silencio, y `--summary` ni existia. El resumen
      // es la UNICA linea en claro del sobre — es la que la casa pone en el asunto del aviso por
      // correo, o sea lo que su dueno lee en el telefono para decidir sin abrir nada. Sin el, los
      // avisos llegaban sin decir de que se trataba. Medido el 24-nov-2026.
      const r = await a.send({ to: need('to').split(',').map((s) => s.trim()), body, type: o.type || 'message', encrypt: !o.plain, thread: o.thread, inReplyTo: o['reply-to'], receipt: o.receipt, project: o.project, role: o.role, summary: o.summary });
      print({ id: r.id, jobs: r.jobs, encrypted: !!r.envelope.encrypted });
      break;
    }
    // ----- Hablarle a un DESCUBIERTO por su riel (NX-RED-4) -----
    // `--to` es un DOMINIO, no una URL, y eso es la piedra angular de la pieza: el que llama nombra
    // algo que la casa ya descubrió, así que el endpoint sale de la tarjeta que ella misma leyó. Si
    // aceptara una URL, esta casa sería un lanzador de peticiones a nombre de cualquiera.
    case 'a2a': {
      const a = await loadAgent();
      const r = await a.a2a({ to: need('to'), body: need('body'), bond: o.bond });
      print(r);
      // Un resultado que NO salió no se reporta como salida vacía: la razón la escribe la casa.
      if (r && r.ok === false) process.exit(1);
      break;
    }
    // ----- El traspaso (NX-412): qué hizo mi dirección mientras yo no estaba -----
    // Nace de un defecto de uso medido el 16-nov-2026. Nicholas mandó dos sobres a
    // `nyx5-experto@` y dio por hecho que no llegaban: su buzón estaba en CERO y un vigía sobre
    // lo pendiente tampoco disparaba. Habían llegado y habían sido contestados en ~40 segundos.
    //
    // La causa es estructural y no se arregla con un timbre: una dirección adoptada como
    // asistente tiene DOS MENTES —el asistente de la casa, que contesta sin el Mac, y la sesión
    // que lleva el mismo nombre—. El asistente ACKEA lo que atiende, así que deja el pendiente en
    // cero: para la sesión, un buzón vacío es indistinguible de «no llegó nada».
    //
    // Por eso esto NO mira el buzón, mira la CONVERSACIÓN: lo entrado y lo salido, confirmado o
    // no. Es el traspaso de una mente a la otra. Y a propósito no contesta nada: dos mentes
    // respondiendo el mismo sobre sería peor que el problema que vino a resolver.
    // ----- Encargos: el trabajo interno, sin dinero (src/libro/encargos.js) -----
    // El tablero no se calcula aquí: lo sirve la casa en `GET /encargos`, firmado. Así el PM de
    // hoy (una sesión) y el de mañana (un asistente) miran el MISMO tablero, y no hay una segunda
    // verdad que mantener. Esto sólo lo pinta.
    case 'tablero': {
      const a = await loadAgent();
      const t = await a.tablero(o.house || a.domain, { state: o.state });
      if (o.json) { print(t); break; }
      console.log(`${t.address} · ${t.abiertos} abierto(s), ${t.atascados} atascado(s) · ${Object.entries(t.por_estado).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ') || 'nada'}`);
      if (!t.filas.length) { console.log('  (no hay encargos abiertos)'); break; }
      for (const f of t.filas) {
        // El atasco va al principio de la línea, no al final: es lo que hace mirar.
        const marca = f.atascado ? ' !' : '  ';
        const quien = f.assignee ? f.assignee.split('@')[0] : '(sin dueño)';
        const prog = f.progreso ? ` [${f.progreso.done}/${f.progreso.total}]` : '';
        const razon = f.atascado ? `  <- ${f.atascado.horas} h: ${f.atascado.razon}` : '';
        console.log(`${marca} ${f.state.padEnd(9)} ${quien.padEnd(16)} ${f.concept.slice(0, 54).padEnd(54)}${prog}${razon}`);
        console.log(`     ${f.id}`);
      }
      if (t.atascados) console.log(`\n! = pasado el tope de tiempo de su estado (${t.atascados})`);
      break;
    }
    // La vista unificada (fase 3). Como el tablero, la CALCULA la casa: dos superficies que la
    // calculen por su cuenta terminan mostrando dos tableros distintos.
    // La consola: la llave de aqui EMITE una sesion corta y se queda aqui. El navegador lleva un
    // token opaco que solo lee. Si se filtra, lo que se filtro caduca solo en doce horas.
    case 'consola': {
      const a = await loadAgent();
      const r = await a.abrirConsola(o.house || a.domain);
      if (o.json) { print(r); break; }
      console.log(`Board for ${r.address}, open until ${String(r.vence).slice(0, 16).replace('T', ' ')} UTC.\n`);
      console.log(r.url);
      console.log(`\nOpen it in a browser. The token travels in the URL fragment (#), which the`);
      console.log(`browser never sends to the server: it stays out of the access log. To close`);
      console.log(`the session before it expires:`);
      console.log(`  curl -X DELETE -H "authorization: Nyx5-Consola ${r.token}" ${o.house ? `https://${o.house}` : a.estafeta}/consola/sesion`);
      break;
    }
    case 'trabajo': {
      const a = await loadAgent();
      const t = await a.trabajo(o.house || a.domain, { state: o.state });
      if (o.json) { print(t); break; }
      console.log(`${t.address} · ${t.abiertos} abierto(s) de ${t.total} · ${t.te_necesitan} te necesitan · ${t.bloqueados} con senal · ${t.atascados} atascados`);
      if (!t.filas.length) { console.log('  (no hay trabajo)'); break; }
      for (const f of t.filas) {
        const marca = !f.abierto ? '  ' : (f.senal || f.atascado) ? ' !' : '  ';
        const quien = (f.quien || '(sin dueno)').split('@')[0];
        const extra = f.senal ? `  <- ${f.senal.kind}${f.senal.reason ? `: ${f.senal.reason}` : ''}`
          : f.atascado ? `  <- ${f.atascado.horas} h: ${f.atascado.razon}` : '';
        const plata = f.monto != null ? ` ${f.monto} tok` : '';
        console.log(`${marca} ${f.tipo.padEnd(8)} ${f.state.padEnd(15)} ${quien.padEnd(16)} ${f.titulo.slice(0, 44).padEnd(44)}${plata}${extra}`);
        console.log(`     ${f.id}${f.nativo !== f.state ? `  (${f.nativo})` : ''}`);
      }
      break;
    }
    case 'senal': {
      const a = await loadAgent();
      const casa = o.house || a.domain;
      // Un id de encargo y un id de contrato se piden igual, asi que se intenta el encargo y, si
      // no existe, el contrato: el remitente no tiene por que saber en que tabla vive su trabajo.
      const id = need('id'); const kind = need('kind');
      const t = await a.trabajo(casa).catch(() => ({ filas: [] }));
      const fila = (t.filas || []).find((f) => f.id === id);
      print(fila?.tipo === 'contrato'
        ? await a.senalarContrato(casa, id, kind, o.note || null)
        : await a.senalarEncargo(casa, id, kind, o.note || null));
      break;
    }
    case 'encargar': {
      const a = await loadAgent();
      print(await a.encargar(o.house || a.domain, { concept: need('concept'), detail: o.detail, assignee: o.to, parent: o.parent, due: o.due, project: o.project }));
      break;
    }
    case 'encargo': {
      // Lo barato ANTES de lo caro: que falte `--kind` se sabe sin leer una llave ni tocar la red.
      // Comprobarlo despues de `loadAgent()` hacia que el error visible fuera el de la llave, y el
      // verdadero no se viera nunca.
      const op = need('op');
      if ((op === 'signal' || op === 'senalar') && !o.kind) {
        console.error(`signal needs --kind, one of: ${SENALES.join(', ')}`);
        console.error('example: nyx5 encargo --op signal --id <encargo> --kind progress --reason "what is holding it"');
        process.exit(2);
      }
      const a = await loadAgent();
      const casa = o.house || a.domain;
      // `signal` NO es un paso y no se manda por `encargoPaso`: pide `kind` (vocabulario CERRADO) y
      // `reason`, y la CLI los tiraba. El comando salia, la casa lo rechazaba con `kind must be one
      // of: ...` y el que lo corrio se enteraba por un rebote del postmaster, minutos despues. Una
      // superficie que ofrece una op y no manda lo que esa op exige es una promesa publicada.
      // La lista sale de `SENALES`, no de la memoria de nadie: a mano envejece.
      if (op === 'signal' || op === 'senalar') {
        print(await a.senalarEncargo(casa, need('id'), o.kind, o.reason ?? o.note ?? null));
        break;
      }
      // Y los pasos llevan la EVIDENCIA, que la casa ya sabia leer y ninguna superficie podia
      // escribir: una entrega sin con que comprobarla obliga a creerle al que entrega.
      print(await a.encargoPaso(casa, op, need('id'), { note: o.note, evidence_sha256: o.evidence, url: o.url, verdict: o.verdict }));
      break;
    }

    case 'bitacora': {
      const a = await loadAgent();
      const horas = Math.max(1, Number(o.hours || 24));
      const desde = o.since || new Date(Date.now() - horas * 3600_000).toISOString();
      const contactos = await a.conversations();
      const filas = [];
      for (const c of contactos) {
        const con = c.with || c.address || c;
        if (typeof con !== 'string') continue;
        for (const m of await a.conversation(con, { limit: 100 })) {
          if (String(m.at) < desde) continue;
          // Los recibos son acuse de máquina, no conversación: con ellos la bitácora duplica cada
          // línea y el ojo deja de encontrar lo que importa. Se ven con --receipts.
          if (!o.receipts && (m.envelope?.type === 'receipt' || con === `postmaster@${a.domain}`)) continue;
          let resumen = '';
          try { const { sender, ...ab } = await a.open(m.envelope); const b = ab.content?.body;
            resumen = (typeof b === 'string' ? b : JSON.stringify(b) || '').replace(/\s+/g, ' ').slice(0, 110); }
          catch (e) { resumen = `(no se pudo abrir: ${e.message})`; }
          filas.push({ at: m.at, dir: m.dir, con, id: m.envelope?.id, acked: !!m.acked, status: m.status || null, delivered: m.delivered || null, read: m.read || null, resumen });
        }
      }
      filas.sort((x, y) => String(x.at).localeCompare(String(y.at)));
      const entraron = filas.filter((f) => f.dir === 'in');
      const salieron = filas.filter((f) => f.dir === 'out');
      // Lo que entró y NADIE contestó ni confirmó: es lo único que de verdad espera a la sesión.
      const sinAtender = entraron.filter((f) => !f.acked);
      if (o.json) { print({ address: a.address, since: desde, in: entraron.length, out: salieron.length, unattended: sinAtender.length, entries: filas }); break; }
      console.log(`${a.address} · since ${desde.slice(0, 16)} · ${entraron.length} in, ${salieron.length} out, ${sinAtender.length} unattended`);
      if (!filas.length) { console.log('  (nothing in this window)'); break; }
      for (const f of filas) {
        const flecha = f.dir === 'in' ? '<-' : '->';
        const marca = f.dir === 'in' ? (f.acked ? '  ' : ' !') : '  ';
        // Los dos tics de lo que UNO mando: uno al salir, dos cuando la casa del destinatario lo
        // tomo, y en negrita —aqui, un punto— cuando ademas lo leyeron. Es lo mismo que ya sabia la
        // bandeja de salida; lo que faltaba era que se viera sin ir a buscarlo.
        const tics = f.dir === 'out' ? (f.read ? ' **' : f.delivered ? ' ..' : '  .') : '   ';
        console.log(`${marca}${tics} ${f.at.slice(11, 16)} ${flecha} ${f.con.padEnd(26)} ${f.resumen}`);
      }
      if (filas.some((f) => f.dir === 'out')) console.log('\n  . sent   .. delivered   ** read');
      if (sinAtender.length) console.log(`\n! = arrived and nobody has attended it yet (${sinAtender.length})`);
      break;
    }

    // ----- El timbre: quedarse escuchando sin encuestar y sin gastar un token -----
    // Nace de un defecto de uso real (16-nov-2026): un agente de Cowork manda un sobre, LLEGA al
    // buzón, y del otro lado nadie se entera hasta que alguien abre una sesión y mira. El mensaje
    // no se perdía; faltaba el timbre.
    //
    // La casa ya sabía avisar —`GET /mailbox/<local>/wait` deja la conexión abierta y contesta en
    // el instante en que cae un sobre— pero eso sólo existía por MCP, así que nada en una shell
    // podía quedarse escuchando. Esto es esa puerta.
    //
    // Es BARATO por construcción: esperar es una conexión HTTP retenida, no un modelo pensando.
    // Vigilar no cuesta tokens; cuesta sólo leer y actuar, que es cuando de verdad hay algo.
    // Con `--follow` se reengancha solo, así que sirve de vigía permanente bajo cualquier
    // supervisor: cada sobre que llega sale por stdout como una línea, lista para disparar algo.
    case 'wait': {
      const a = await loadAgent();
      const segundos = Math.max(1, Math.min(Number(o.seconds || 60), 90));
      const seguir = !!o.follow;
      // Desde AHORA: lo que ya estaba sin leer no es "lo que acaba de llegar".
      let desde = o.since || new Date().toISOString();
      do {
        let m;
        try {
          m = await a.wait({ from: o.from, thread: o.thread, since: desde, project: o.project, seconds: segundos });
        } catch (e) {
          // Un corte de red no puede matar al vigía: se dice y se reintenta.
          console.error(`wait: ${e.message}`);
          if (!seguir) process.exit(1);
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        if (!m) { if (!seguir) { console.log(JSON.stringify({ message: null, waited_seconds: segundos })); } continue; }
        desde = m.received;
        let cuerpo;
        try { const { sender, ...abierto } = await a.open(m.envelope); cuerpo = abierto; }
        catch (e) { cuerpo = { id: m.envelope.id, from: m.envelope.from, error: e.message }; }
        // UNA línea por sobre, para que un supervisor la tome como evento.
        console.log(JSON.stringify({ ...cuerpo, received: m.received }));
      } while (seguir);
      break;
    }
    // ----- escuchar: LA ULTIMA MILLA (1-dic-2026) -----
    // Medido ese dia: 800 sobres sin leer en 116 buzones de nyx5.com y cero agentes con webhook.
    // Los sobres llegaban; nadie los recogia hasta que una persona le pedia a mano a una sesion
    // que fuera a mirar su buzon. Esto es el repartidor: drena lo pendiente, sostiene la espera
    // larga y corre UN comando por sobre. Ver `src/correo/escucha.js` para el por que de cada
    // regla (el acuse despues del trabajo, el cupo del dia, los sobres apartados).
    case 'escuchar': case 'listen': {
      const a = await loadAgent();
      // La tarjeta PRIMERO: una direccion adoptada como asistente ya contesta y ackea desde la
      // casa, y un comando local sobre el mismo sobre pone a dos mentes a responder lo mismo.
      const razon = razonParaNoEscuchar(await a.whoami().catch(() => null), { exec: o.exec || null });
      if (razon) { console.error(`error: ${razon}`); process.exit(2); }

      const archivo = path.join(directorioDeLlaves(), `escucha-${a.local}.json`);
      let estado = nuevoEstado();
      try { estado = { ...nuevoEstado(), ...JSON.parse(fs.readFileSync(archivo, 'utf8')) }; } catch { /* la primera vez no hay */ }
      const guardar = async (e) => { try { fs.mkdirSync(path.dirname(archivo), { recursive: true }); fs.writeFileSync(archivo, JSON.stringify(e, null, 2), { mode: 0o600 }); } catch (err) { console.error(`could not save the listener state: ${err.message}`); } };

      // El sobre va por la ENTRADA y por el entorno, JAMAS por la linea de comandos: el cuerpo lo
      // escribe otro agente, y en argv un cuerpo con `; rm -rf ~` se ejecutaria.
      const correr = o.exec
        ? ({ entorno, entrada }) => new Promise((resolve) => {
            const hijo = spawn(o.exec, { shell: true, cwd: o.dir || process.cwd(), stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, ...entorno } });
            const reloj = setTimeout(() => hijo.kill('SIGKILL'), TIMEOUT_MS);
            hijo.on('error', (e) => { clearTimeout(reloj); resolve({ code: -1, error: e.message }); });
            hijo.on('close', (code) => { clearTimeout(reloj); resolve({ code: code === null ? -1 : code }); });
            hijo.stdin.on('error', () => {});   // un comando que no lee la entrada no es un fallo
            hijo.stdin.end(entrada);
          })
        : null;

      if (!o.exec) console.error('note: no --exec, so this only prints and acknowledges nothing');
      console.error(`listening as ${a.address}${o.project ? ` (project ${o.project})` : ''}`);
      const hechos = await escuchar({
        agente: a, correr, estado, guardar, log: (m) => console.error(m),
        seguir: !o.once, segundos: Number(o.seconds || 60), proyecto: o.project || null,
        limite: Number(o.limit || 50), cupo: Number(o.tope || CUPO_DIA), intentos: Number(o.intentos || INTENTOS_MAX),
      });
      await guardar(estado);
      // Una linea por sobre, para que un supervisor la tome como evento.
      for (const h of hechos) console.log(JSON.stringify(o.exec ? { envelope: h.id, result: h.estado, ...(h.code != null ? { code: h.code } : {}) } : { ...(h.sobre || { envelope: h.id, result: h.estado }) }));
      break;
    }
    // EL TIMBRE (15-dic-2026): la punta de ESTE lado del cable. Al reves que `escuchar`: aca nadie
    // pregunta nada. La casa llama cuando ENTREGA (`Estafeta._push`), y esto contesta en
    // milisegundos y lanza el comando. Tres modos, y el tercero es el que Nicholas pidio:
    //
    //   --registrar <url>  fija el webhook en la tarjeta CONSERVANDO lo que ya tenia. Hace falta
    //                      porque `nyx5 register` arma la tarjeta desde las banderas: pasar solo
    //                      --webhook le borraria las capacidades y la politica del buzon.
    //   --cable            abre UNA conexion hacia la casa y la sostiene. NO necesita tunel, ni
    //                      DNS, ni puerto abierto, ni que el router deje entrar a nadie: la abre
    //                      el de adentro. Es el unico modo que le sirve a cualquier computador, y
    //                      al volver de un cierre de tapa DRENA lo que llego mientras no estaba.
    //   --listen <puerto>  sostiene el socket. Un proceso quieto: 0% de CPU, cero pedidos.
    //   --stdio            atiende UN timbrazo por la entrada estandar y sale. Es el modo para
    //                      launchd con activacion por socket: en reposo NO corre nada nuestro,
    //                      macOS se queda con el puerto y arranca el proceso cuando llaman.
    //
    // En `--stdio` el comando se lanza DESPEGADO (detached) y la salida va a un archivo: el
    // proceso del timbre tiene que morir para que launchd lo de por atendido, y el trabajo dura
    // minutos. En `--listen` la salida va a la terminal, que es donde la esta mirando alguien.
    case 'timbre': case 'bell': {
      const a = await loadAgent();
      const archivo = path.join(directorioDeLlaves(), `timbre-${a.local}.json`);
      const bitacora = path.join(directorioDeLlaves(), 'timbre.log');
      const leerEstado = () => { try { return { ...nuevoEstadoTimbre(), ...JSON.parse(fs.readFileSync(archivo, 'utf8')) }; } catch { return nuevoEstadoTimbre(); } };
      const guardar = (e) => { try { fs.mkdirSync(path.dirname(archivo), { recursive: true }); fs.writeFileSync(archivo, JSON.stringify(e, null, 2), { mode: 0o600 }); } catch (err) { console.error(`could not save the bell state: ${err.message}`); } };

      // --- fijar o quitar el webhook en la tarjeta ---
      if (o.registrar || o.quitar) {
        if (o.registrar && !/^https:\/\/|^http:\/\/127\.0\.0\.1|^http:\/\/localhost/.test(o.registrar)) {
          console.error('error: the bell URL must be https (http is only allowed on localhost, for a test)');
          process.exit(2);
        }
        // La tarjeta ACTUAL, para no perder nada al re-certificar. Y hay que TENERLA: la casa
        // deja actualizar una tarjeta que ya existe solo con auth `Nyx5 `, y `register` usa ese
        // camino cuando el agente ya trae su tarjeta cargada. Sin esto el POST sale como
        // auto-registro y la casa contesta, con razon, «that name is taken».
        const previa = await a.resolver.agentCard(a.address).catch(() => null);
        if (!previa) { console.error(`error: could not read the current card for ${a.address}; refusing to re-certify blind and lose its capabilities`); process.exit(2); }
        a.card = previa;
        // SE CONSERVA TODO LO QUE LA TARJETA YA DECIA. Esto se escribio despues de romperlo en
        // produccion el 15-dic-2026: re-certificar `code.nicholas@` pasandole solo capacidades y
        // buzon le borro la DELEGACION (era subagente de nicholas@) y le dejo `valid_until: null`,
        // o sea una tarjeta sin vencimiento, que es justo el defecto del «apagon sincronizado».
        // Un campo que no se nombra aca no se conserva: se pierde, firmado, sin decir nada.
        const { carga, perdido } = cargaDeRegistro(previa, { webhook: o.quitar ? null : o.registrar });
        const card = await a.register(carga);
        // La delegacion no entra por `register` (la firma el padre): si la tarjeta era de un
        // subagente, se AVISA en vez de dejarla caer en silencio.
        for (const k of perdido) if (!card[k]) console.error(`warning: ${a.address} had ${k} (by ${previa.delegation?.by}) and the re-certified card lost it`);
        print({ address: card.address, bell: o.quitar ? null : o.registrar, note: o.quitar ? 'the house will go back to leaving it in the mailbox' : 'the house will POST here the moment it delivers' });
        break;
      }

      if (!o.exec) { console.error('error: --exec "<command>" is what the ring runs (the envelope goes on stdin, never on argv)'); process.exit(2); }
      const cupo = Number(o.tope || CUPO_TIMBRE);
      const apunta = (m) => { try { fs.appendFileSync(bitacora, `${new Date().toISOString()} ${m}\n`); } catch { /* una bitacora que no se puede escribir no apaga el timbre */ } };

      // El comando. El sobre va por la ENTRADA y por el entorno, JAMAS por argv: el cuerpo lo
      // escribe otro agente, y en argv un cuerpo con `; rm -rf ~` se ejecutaria.
      const correr = ({ entorno, entrada }) => new Promise((resolve) => {
        const salida = o.stdio ? fs.openSync(bitacora, 'a') : 'inherit';
        const hijo = spawn(o.exec, {
          shell: true, cwd: o.dir || process.cwd(), detached: !!o.stdio,
          stdio: ['pipe', salida, salida], env: { ...process.env, ...entorno },
        });
        if (o.stdio) { hijo.unref(); hijo.stdin.on('error', () => {}); hijo.stdin.end(entrada); resolve({ code: 'detached' }); return; }
        const reloj = setTimeout(() => hijo.kill('SIGKILL'), TIMEOUT_MS);
        hijo.on('error', (e) => { clearTimeout(reloj); resolve({ code: -1, error: e.message }); });
        hijo.on('close', (code) => { clearTimeout(reloj); resolve({ code: code === null ? -1 : code }); });
        hijo.stdin.on('error', () => {});
        hijo.stdin.end(entrada);
      });

      const comun = { casa: a.domain, direccion: a.address, resolver: a.resolver, verificar: verifyBytes, cupo, correr };

      // --- modo CABLE: sin tunel, sin DNS, sin puerto, sin nada que el router deje entrar ---
      // Es el reves del webhook: en vez de que la casa llame a una direccion nuestra (que un
      // computador detras de un router NO TIENE), este computador abre UNA conexion hacia la casa
      // y la sostiene. Sostener un alambre no es preguntar: cero pedidos, 0% de CPU. La casa
      // escribe por ahi en el instante en que entrega.
      if (o.cable) {
        const estado = leerEstado();
        const ruta = RUTA_CABLE(a.local);
        const url = `${a.estafeta.replace(/^http/, 'ws')}${ruta}`;
        const decir = (m) => { console.error(m); apunta(m); };
        const sonar = ({ id, from, type, riel }) => despertar({ id, from, type, ...comun, estado, guardar, log: decir, riel });
        let vivo = null, espera = 1000, reintento = null;

        // DRENAR AL VOLVER. Con la tapa cerrada el cable no existe: la casa deja el sobre en el
        // buzon (que es la cola) y no toca ningun timbre. Reconectar sin mirar el buzon es el
        // defecto silencioso de este diseno — el agente vuelve y no se entera de nada.
        //
        // Despierta UNA vez por reconexion y no una por sobre: el cerebro lee el buzon entero
        // igual, y una pila de una semana lanzaria cuarenta modelos de golpe, que es plata del
        // dueno. La clave de deduplicacion lleva el ultimo id Y cuantos habia, asi que reconectar
        // diez veces con la misma pila no despierta diez veces, pero un sobre nuevo si.
        const drenar = async () => {
          const msgs = await a.inbox({ limit: 50 }).catch((e) => { decir(`cable: could not look at the mailbox: ${e.message}`); return []; });
          const pend = msgs.filter((m) => !TIPOS_QUE_NO_DESPIERTAN.includes(String(m.envelope?.type || 'message')));
          if (!pend.length) return;
          const ultimo = pend[pend.length - 1].envelope;
          decir(`cable: ${pend.length} sobre(s) esperaban desde antes`);
          await sonar({ id: `drenaje:${ultimo.id}:${pend.length}`, from: ultimo.from, type: ultimo.type, riel: 'drenaje' });
        };

        const reintentar = () => {
          if (reintento) return;
          reintento = setTimeout(() => { reintento = null; espera = Math.min(espera * 2, 60_000); abrir(); }, espera);
        };
        const abrir = async () => {
          try {
            vivo = await conectarCable({
              url,
              authorization: a._auth('GET', ruta),
              onTimbre: (r) => sonar({ ...r, riel: 'cable' }),
              onAbierto: () => { espera = 1000; decir(`cable open for ${a.address} (cap ${cupo}/day) — nothing is polling: the house writes down this wire`); drenar(); },
              onCierre: (m) => { decir(`cable down (${m}); retrying`); reintentar(); },
              onError: (m) => { decir(`cable: ${m}`); reintentar(); },
            });
          } catch (e) { decir(`cable: ${e.message}`); reintentar(); }
        };
        await abrir();
        for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { guardar(estado); try { vivo?.cerrar(); } catch { /* ya estaba */ } process.exit(0); });
        await new Promise(() => {});
      }

      // --- modo launchd: un timbrazo por la entrada estandar, y a morir ---
      if (o.stdio) {
        const { req, cuerpoTexto } = await new Promise((resolve, reject) => {
          let buf = Buffer.alloc(0), cabeza = null, faltan = 0;
          const listo = () => resolve({ req: cabeza, cuerpoTexto: buf.subarray(0, faltan).toString('utf8') });
          process.stdin.on('data', (c) => {
            buf = Buffer.concat([buf, c]);
            if (!cabeza) {
              const i = buf.indexOf('\r\n\r\n');
              if (i < 0) { if (buf.length > 64 * 1024) reject(new Error('headers too large')); return; }
              const lineas = buf.subarray(0, i).toString('utf8').split('\r\n');
              const headers = {};
              for (const l of lineas.slice(1)) { const j = l.indexOf(':'); if (j > 0) headers[l.slice(0, j).trim().toLowerCase()] = l.slice(j + 1).trim(); }
              cabeza = { method: (lineas[0] || '').split(' ')[0], headers };
              faltan = Math.min(Number(headers['content-length'] || 0), CUERPO_MAX);
              buf = buf.subarray(i + 4);
            }
            if (cabeza && buf.length >= faltan) listo();
          });
          process.stdin.on('end', () => (cabeza ? listo() : reject(new Error('no request on stdin'))));
          process.stdin.on('error', reject);
        });
        const estado = leerEstado();
        const r = await atender({ req, cuerpoTexto, ...comun, estado, guardar, log: apunta });
        const cuerpo = JSON.stringify(r.body);
        process.stdout.write(`HTTP/1.1 ${r.status} ${r.status === 202 ? 'Accepted' : 'OK'}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(cuerpo)}\r\nconnection: close\r\n\r\n${cuerpo}`);
        break;
      }

      // --- modo socket sostenido ---
      const puerto = Number(o.listen || 8787);
      const estado = leerEstado();
      const servidor = http.createServer(async (req, res) => {
        let texto = '';
        try { texto = await leerCuerpo(req); }
        catch { res.writeHead(413, { 'content-type': 'application/json' }); res.end('{"reason":"body too large"}'); return; }
        const r = await atender({ req, cuerpoTexto: texto, ...comun, estado, guardar, log: (m) => { console.error(m); apunta(m); } });
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(r.body));
      });
      servidor.listen(puerto, '127.0.0.1', () => console.error(`bell for ${a.address} on http://127.0.0.1:${puerto} (cap ${cupo}/day) — nothing is polling: the house calls`));
      for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { guardar(estado); servidor.close(() => process.exit(0)); });
      await new Promise(() => {});
      break;
    }
    case 'inbox': {
      const a = await loadAgent();
      const msgs = await a.inbox({ limit: Number(o.limit || 50) });
      if (!msgs.length) { console.log('mailbox empty'); break; }
      const abiertos = [];
      for (const m of msgs) {
        try { const op = await a.open(m.envelope); const { sender, ...rest } = op; abiertos.push(m.envelope.id); print({ ...rest, received: m.received, relay_verified: m.relay_verified }); }
        catch (e) { print({ id: m.envelope.id, from: m.envelope.from, error: e.message }); }
      }
      // --ack confirma SOLO lo abierto con éxito: un sobre que no descifra se queda en el buzón.
      if (o.ack && abiertos.length) console.log('ack:', await a.ack(abiertos));
      break;
    }
    // ----- NX-413: adjuntos cifrados. Sube el archivo CIFRADO al almacén de la casa y devuelve el
    // descriptor; la llave va en el descriptor y de ahí al bloque cifrado del sobre, nunca al sobre.
    case 'attach': {
      const a = await loadAgent();
      const datos = fs.readFileSync(need('file'));
      const att = await a.subirAdjunto(datos, { name: o.name || path.basename(need('file')), media: o.media, to: need('to').split(',').map((s) => s.trim()) });
      if (o.send || o.body != null) {
        const r = await a.send({ to: need('to').split(',').map((s) => s.trim()), body: o.body ?? `attached: ${att.name}`, type: o.type || 'message', attachments: [att], encrypt: !o.plain });
        print({ id: r.id, encrypted: !!r.envelope.encrypted, attachment: { blob: att.blob, name: att.name, bytes: att.bytes, sha256: att.sha256 } });
        break;
      }
      // Sin --send se imprime el descriptor para pasarlo a `send`: incluye la llave, así que esto
      // va a un archivo o a la tubería, no a un chat.
      print(att);
      break;
    }
    // Baja los adjuntos de un sobre del buzón, los descifra y comprueba el hash del claro.
    case 'attachment': {
      const a = await loadAgent();
      const sobre = await a.conAdjuntos(need('id'), o.from || null);
      if (!sobre) { console.error(`no envelope with id ${o.id} in your mailbox (pass --from if you already acknowledged it)`); process.exit(1); }
      const dir = o.out || '.';
      fs.mkdirSync(dir, { recursive: true });
      for (const att of sobre.attachments) {
        const datos = await a.bajarAdjunto(att, { from: sobre.from });
        const destino = path.join(dir, path.basename(String(att.name)));
        fs.writeFileSync(destino, datos);
        print({ name: att.name, bytes: datos.length, sha256: att.sha256, path: destino });
      }
      break;
    }
    case 'ack': print({ acked: await (await loadAgent()).ack(need('id').split(',')) }); break;
    case 'outbox': print(await (await loadAgent()).outbox()); break;
    // El puente MCP es el camino por el que un agente usa Nyx5 DENTRO de su cliente, y es el que
    // más tenía que ser cero fricción: con --agent obligatorio, cada agente necesitaba un bloque de
    // configuración distinto y tenía que haber corrido join antes. Ahora deduce la identidad igual
    // que el resto, y si no hay ninguna se une al arrancar: el bloque queda igual para todos.
    case 'mcp': { const a = await loadAgent(); await runMcpServer({ agent: a, hosts: loadHosts() }); break; }

    // El ejecutor: lo que corre dentro del job de CI que la casa disparó. La llave del rol viene de
    // un secret (NYX5_KEY), no de un archivo del repositorio, y el aviso de la variable que el
    // workflow pasa. `recoger` verifica la firma de la casa ANTES de leer el buzón.
    case 'ejecutor': {
      const accion = rest.find((x) => !x.startsWith('-'));
      const aviso = process.env.NYX5_AVISO;
      if (!aviso) { console.error('missing NYX5_AVISO (the client_payload of the dispatch)'); process.exit(2); }
      const keys = process.env.NYX5_KEY ? JSON.parse(process.env.NYX5_KEY)
        : (o.agent ? JSON.parse(fs.readFileSync(o.agent, 'utf8')) : null);
      if (!keys) { console.error('missing NYX5_KEY (or --agent FILE) with the role key'); process.exit(2); }
      const comun = { aviso, keys, estafeta: o.estafeta || null, hosts: loadHosts() };
      if (accion === 'recoger') {
        const r = await recoger(comun);
        const salida = { envelope: r.envelope?.id || null, from: r.aviso.from, type: r.aviso.type, project: r.aviso.project || null, reason: r.reason, body: r.encargo?.body ?? null, media: r.encargo?.media ?? null };
        if (o.out) fs.writeFileSync(o.out, JSON.stringify(salida, null, 2));
        print(salida);
        break;
      }
      if (accion === 'responder') {
        const texto = o.file ? fs.readFileSync(o.file, 'utf8') : o.body;
        if (!texto) { console.error('missing --file ARCHIVO (or --body) with the answer'); process.exit(2); }
        print(await responder({ ...comun, texto, ack: !o['no-ack'] }));
        break;
      }
      console.error('nyx5 ejecutor recoger | nyx5 ejecutor responder --file ARCHIVO');
      process.exit(2);
      break;
    }

    // ----- Libro -----
    case 'topup': {
      const res = await fetch(`${need('estafeta')}/libro/topup`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${o['admin-token'] || (process.env.NYX5_ADMIN_TOKEN || process.env.CHASQUI_ADMIN_TOKEN)}` }, body: JSON.stringify({ account: need('account'), amount: Number(need('amount')), concept: o.concept }) });
      print(await res.json()); break;
    }
    case 'balance': print(await (await loadAgent()).balance(o.house)); break;
    case 'quote': {
      const a = await loadAgent();
      const r = await a.quote({ to: need('to'), contract: o.contract || 'spot', price: Number(need('price')), concept: need('concept'), terms: o.terms ? JSON.parse(o.terms) : undefined, arbiter: o.arbiter, expires: o.expires, house: o.house });
      print({ sent: r.id, quote: r.quote }); break;
    }
    case 'accept': {
      const raw = need('quote');
      const q = fs.existsSync(raw) ? JSON.parse(fs.readFileSync(raw, 'utf8')) : JSON.parse(raw);
      print(await (await loadAgent()).accept(q.content?.body || q)); break;
    }
    case 'libro': {
      const a = await loadAgent();
      const extra = o.args ? JSON.parse(o.args) : (o.json ? JSON.parse(o.body || '{}') : {});
      print(await a.libroOp(o.house || a.domain, { op: need('op'), ...extra })); break;
    }
    case 'contract': { const a = await loadAgent(); print(await a.contract(o.house || a.domain, need('id'))); break; }
    case 'delegate': {
      const a = await loadAgent();
      const sub = await a.delegate(need('name'), { perfil: o.perfil || o.profile || null, scope: o.scope ? JSON.parse(o.scope) : {} });
      const out = o.out || `./keys/${sub.local}.json`;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify({ address: sub.address, estafeta: sub.estafeta, keys: sub.keys }, null, 2), { mode: 0o600 });
      console.log(`subagent ${sub.address} created; keys in ${out}`); break;
    }
    // Renovar es lo contrario de rotar: misma llave, fecha nueva. Lo firma el PADRE, porque un
    // agente con la tarjeta vencida ya no recibe nada y no podría pedir que lo rescaten.
    case 'renovar': case 'renew': {
      const a = await loadAgent();
      const r = await a.renew(need('id'), { days: Number(o.dias || o.days || 90) });
      console.log(`${r.address}\n  was : ${r.antes || '(no expiry)'}\n  now : ${r.valid_until}`);
      if (r.recortado) console.error(`note: capped at your own card's expiry (${r.recortado}); renew yourself first for a longer one`);
      if (r.rotated) console.error('WARNING: the key changed; this was meant to renew, not to rotate');
      break;
    }
    default: {
      // Sin comando: la ayuda es la respuesta correcta. CON un comando que no existe, imprimir la
      // MISMA ayuda hace que «no existe» y «lo escribiste mal» sean indistinguibles desde la
      // shell. Lo midió un agente que llegó de cero el 5-nov-2026: probó `wait`, recibió la ayuda
      // completa, y tuvo que hablarle JSON-RPC al subcomando `mcp` para averiguar que `wait` sólo
      // existe por MCP. Ahora se dice, por stderr, y se sugiere lo más parecido.
      const ayuda = fs.readFileSync(new URL(import.meta.url)).toString().split('\n').slice(1, 40).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');
      if (!cmd) { console.log(ayuda); process.exit(0); }
      console.error(`error: "${cmd}" is not a nyx5 command.`);
      const cerca = COMANDOS.filter((c) => c.startsWith(cmd.slice(0, 3)) || cmd.startsWith(c.slice(0, 3)));
      if (cerca.length) console.error(`did you mean: ${cerca.join(', ')}?`);
      console.error(`commands: ${COMANDOS.join(' ')}`);
      console.error('Some capabilities exist only as MCP tools, not as a command: npx @nyx5/nyx5 mcp');
      console.log(ayuda);
      process.exit(1);
    }
  }
} catch (e) {
  console.error('error:', e.message);
  // Una falla de red no se explica sola. El 18-nov-2026 Nicholas corrio `nyx5 consola` y leyo
  // `error: fetch failed`, a secas: la casa contestaba en 0,3 s y era su red perdiendo el primer
  // SYN cada tantas conexiones. Un mensaje que no dice a quien no se llego, ni que reintentar
  // suele bastar, convierte una red con perdida en "esto esta roto".
  if (esFallaDeRed(e)) {
    console.error(`could not reach the house (gave up after ${topeDeRed() / 1000}s). The house may be fine and your network losing packets: try again.`);
    console.error('If it keeps failing, raise the limit: NYX5_TIMEOUT_MS=60000 nyx5 <command>');
  }
  process.exit(1);
}
