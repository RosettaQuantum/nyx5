#!/usr/bin/env node
// Nyx5/1 — LA FUENTE DE DOMINIOS (NX-RED-3): de dónde salen los dominios que el descubridor mira.
//
// POR QUÉ EXISTE. El descubridor (NX-RED-1) está desplegado y encendido, y recibe UN dominio
// concreto por llamada. La cifra que mide el alcance de la red —D, descubiertas— quedó en 3 porque
// nadie le daba dominios, y la regla de cortesía del descubridor PROHÍBE la salida fácil: no se
// adivinan nombres ni se barren rangos. Así que la pieza que faltaba no es más descubridor: es una
// fuente de dominios **con evidencia publicada de que ahí hay una tarjeta**.
//
// QUÉ CUENTA COMO EVIDENCIA, Y ES TODA LA DISCIPLINA DE ESTE ARCHIVO. Un candidato entra sólo si
// un documento público lo dice LITERALMENTE:
//   - un archivo `.well-known/agent-card.json` (o `agent.json`) en un repositorio público, cuya
//     propia tarjeta declara el endpoint (`url`, `supportedInterfaces[].url`,
//     `additionalInterfaces[].url`): el dueño escribió ese host, no lo dedujimos;
//   - el `homepage` que el repositorio que contiene esa tarjeta declara en GitHub: es el sitio que
//     su dueño publica como suyo, y es donde ese `.well-known/` se sirve.
// Y por eso NO se deriva el apex de un host (`api.moltrust.ch` no autoriza a pedirle a
// `moltrust.ch`): recortar una etiqueta es adivinar un nombre, que es justo lo que la cortesía del
// descubridor promete no hacer. Precisión sobre cobertura: preferimos menos candidatos a un
// candidato que nadie publicó.
//
// UN CANDIDATO NO ES UNA DESCUBIERTA. Este archivo produce HIPÓTESIS. La cifra D la escribe el
// descubridor, y sólo con lo que contestó 200 con una tarjeta válida: lo cuida el propio
// descubridor («sólo se guarda lo que se alcanzó»). Ninguna cuenta de este padrón puede sumarse a
// D, y `scripts/sembrar-descubrimiento.mjs` es el único que las convierte —midiendo.
//
// FALLA HACIA EL RUIDO. Una búsqueda que revienta no devuelve cero: devuelve `null` y el resumen
// imprime `?`. Un cero silencioso aquí se lee como «no hay nadie publicando tarjetas», que es una
// afirmación falsa sobre el mundo y se repite.
//
// USO
//   node scripts/fuente-de-dominios.mjs                 # busca, acumula en el padrón, resume
//   node scripts/fuente-de-dominios.mjs --paginas 5     # más páginas por consulta (100 por página)
//   node scripts/fuente-de-dominios.mjs --seco          # busca y resume, SIN escribir el padrón
// Necesita `gh` autenticado (la búsqueda de código de GitHub exige credencial).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { NO_PUBLICOS } from '../src/correo/medidor.js';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const PADRON = path.join(AQUI, 'fuente-de-dominios.json');

// Las consultas, cada una con su razón y su corpus MEDIDO el 2-dic-2026 (`total_count` de la API).
// Las dos primeras son las DOS rutas que el descubridor conoce, porque el terreno tiene dos formas
// (spec 1.0 y la v0.2.5 que sigue en despliegues reales, Atlassian Rovo entre ellos).
//
// El techo de la búsqueda de código de GitHub es de 1.000 resultados POR CONSULTA, así que lo que
// amplía el padrón es VARIAR la consulta, no pedir más páginas de la misma. Se midió antes de
// agregar ninguna: `path:.well-known` daba 481 + 596 = 1.077 archivos, o sea que el techo NO era lo
// que nos limitaba — era que sólo mirábamos dentro de `.well-known`. Una tarjeta publicada en otra
// ruta la publicó su dueño igual.
//
// La regla que NO se rompe al agregar una consulta: tiene que estar ANCLADA a un nombre de archivo
// o a un campo que sólo existe en una tarjeta A2A. Una consulta por una palabra común
// (`"protocolVersion" "skills"` da 19.104) devuelve JSON de cualquier cosa, y de ahí saldrían hosts
// que nadie publicó como agente: sería adivinar con más pasos. Lo cuida `test/fuente-de-dominios.test.js`.
export const CONSULTAS = [
  // 481 archivos. La ruta canónica de la spec 1.0.
  'filename:agent-card.json path:.well-known',
  // 596. La ruta de la v0.2.5, viva en despliegues reales.
  'filename:agent.json path:.well-known',
  // 2.536. El MISMO archivo fuera de `.well-known`: muchos repos lo guardan en la raíz, en `cards/`
  // o junto al código del agente, y el endpoint que declara lo escribió su dueño igual.
  'filename:agent-card.json',
  // 643. La variante sin guión, que usan varios SDK al generar la tarjeta.
  'filename:agentcard.json',
  // 3.168. `preferredTransport` es un campo del tipo AgentInterface de A2A: un JSON que lo trae es
  // una tarjeta (o la fixture de una). Es el ancla por CAMPO, no por nombre de archivo.
  '"preferredTransport" language:JSON',
  // --- Segunda ampliación, 2-dic-2026 (noche). Las cinco de arriba AGOTARON su padrón: 2.778
  // archivos leídos, 620 candidatos, 0 pendientes, D = 163. Pedirles más páginas no devuelve nada
  // nuevo (están en el techo de 1.000 por consulta), así que crecer es cambiar de ANCLA. Los
  // corpus de abajo se midieron con la API antes de agregarlos, no de memoria.
  //
  // 5.584. `defaultInputModes` es un campo OBLIGATORIO del tipo AgentCard de A2A y no existe en
  // ningún otro esquema conocido: ancla el archivo a la tarjeta sin depender de cómo se llame.
  // Es la que alcanza a las tarjetas guardadas con un nombre que no se nos ocurrió.
  '"defaultInputModes" language:JSON',
  // 7.416. El tipo `AgentInterface` de la 1.0, el que lleva `url` + `transport`. Ya estaba
  // permitido por ANCLADA desde la primera pasada y nunca se usó como consulta.
  '"agentInterface" language:JSON',
  // 12.160. El nombre corto del protocolo como nombre de archivo. Es genérico, y por eso lo deja
  // pasar la tubería y no la consulta: un archivo que no valida como tarjeta A2A se descarta con
  // `faltan_campos`, así que lo que entra al padrón sigue siendo una tarjeta.
  'filename:a2a.json',
  // 636. La variante con guión bajo, que generan los SDK de Python.
  'filename:agent_card.json',
];

/** Una consulta sólo entra si está anclada: nombre de archivo, o un campo propio de A2A. */
export const ANCLADA = /(^|\s)(filename:|path:\.well-known|"preferredTransport"|"agentInterface"|"defaultInputModes")/;

// LO PROPIO SE LISTA. Un filtro que excluyera «lo nuestro» por un patrón de nombres cuenta como
// ajeno todo lo que no reconoce, y el censo del 2-dic ya dio 31 externas que eran todas nuestras.
export const NUESTROS = new Set(['nyx5.com', 'b.nyx5.com', 'chsq.uk', 'b.chsq.uk', 'sigo.uk', 'rosettaquantum.com']);

// Hosts COMPARTIDOS: sirven los archivos de todo el mundo, así que un `.well-known` ahí no es de
// nadie en particular y pedírselo es ruido para ellos y una fila falsa para nosotros. Lista CERRADA
// y con nombre, no un patrón: un patrón sobre «cdn» o «api» barrería sitios reales de sus dueños.
export const COMPARTIDOS = new Set([
  'github.com', 'www.github.com', 'raw.githubusercontent.com', 'githubusercontent.com', 'gist.github.com',
  'gitlab.com', 'bitbucket.org', 'npmjs.com', 'www.npmjs.com', 'pypi.org', 'huggingface.co',
  'cdn.jsdelivr.net', 'unpkg.com', 'schemas.org', 'schema.org', 'a2a-protocol.org', 'google.com', 'www.google.com',
]);

// Túneles EFÍMEROS: el nombre se le asigna a quien abra la sesión y cambia, así que la tarjeta que
// se publicó ahí ya no está y el host de mañana es de otra persona. Pedirle la tarjeta a un host así
// no mide nada y molesta a quien lo tenga en ese momento. Son SUFIJOS y la lista es cerrada: no se
// excluye una plataforma de alojamiento de verdad (render, railway, vercel, workers.dev, run.app),
// donde el subdominio lo eligió su dueño y persiste.
export const EFIMEROS = ['.ngrok-free.app', '.ngrok-free.dev', '.ngrok.io', '.ngrok.app', '.trycloudflare.com', '.loca.lt', '.localhost.run', '.serveo.net'];

// Marcas de plantilla. Un README enseña `https://your-domain.com/...` y eso no es un dominio de
// nadie: pedírselo es molestar a quien sí registró ese nombre.
export const PLANTILLA = /\{|\}|<|>|\$|\(|\)|,|^(?:your|my|example|sample|demo|test|foo|bar|placeholder)[.-]|[.-](?:example|invalid)$|^(?:your|my)-/;

/**
 * El host de una evidencia -> candidato, o null con la razón.
 *
 * DOS DIFERENCIAS DELIBERADAS con `dominioValido` de `medidor.js`, y las dos tienen razón:
 *  - aquí NO se quita `www.`: `www.x.com` y `x.com` son hosts distintos y puede haber tarjeta en uno
 *    y no en el otro. El medidor mide una EMPRESA (y ahí el `www` es ruido); esto alimenta una
 *    petición HTTP a un host concreto, y recortar la etiqueta convertiría una evidencia literal en
 *    una deducción nuestra;
 *  - aquí se descartan además los hosts compartidos y las plantillas, que al medidor no le llegan.
 * LO QUE SÍ ES LA MISMA LECCIÓN, y por eso `NO_PUBLICOS` se importa en vez de copiarse: las tildes
 * NO se borran antes de comprobar (el defecto del 2-dic: `sántander.cl` pasaba como `santander.cl`,
 * que es OTRO dominio). Se pide punycode.
 */
export function hostDeEvidencia(x) {
  const crudo = String(x || '').trim();
  if (!crudo) return { host: null, razon: 'vacío' };
  if (PLANTILLA.test(crudo)) return { host: null, razon: 'plantilla' };
  const d = crudo.toLowerCase().replace(/\.$/, '');
  if (!d || d.length > 253 || !d.includes('.')) return { host: null, razon: 'no es un dominio' };
  const labels = d.split('.');
  if (labels.length < 2) return { host: null, razon: 'no es un dominio' };
  for (const l of labels) if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) return { host: null, razon: 'etiqueta inválida (se pide punycode)' };
  const tld = labels[labels.length - 1];
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return { host: null, razon: 'tld inválido' };
  if (NO_PUBLICOS.test(`.${d}`) || d === 'localhost') return { host: null, razon: 'no es público' };
  if (NUESTROS.has(d)) return { host: null, razon: 'es nuestro' };
  if (COMPARTIDOS.has(d)) return { host: null, razon: 'host compartido' };
  for (const suf of EFIMEROS) if (d.endsWith(suf)) return { host: null, razon: 'túnel efímero' };
  return { host: d, razon: null };
}

/**
 * Los hosts que una tarjeta A2A declara como SUYOS. Las tres formas medidas en tarjetas reales el
 * 2-dic: `url` de primer nivel (0.3), `supportedInterfaces[].url` (1.0) y `additionalInterfaces[].url`.
 * No se inventa una cuarta: una tarjeta sin endpoint no deja candidato, y eso es correcto.
 */
export function hostsDeTarjeta(tarjeta) {
  const urls = [];
  if (tarjeta && typeof tarjeta === 'object') {
    if (typeof tarjeta.url === 'string') urls.push(tarjeta.url);
    for (const k of ['supportedInterfaces', 'additionalInterfaces']) {
      for (const i of Array.isArray(tarjeta[k]) ? tarjeta[k] : []) if (i && typeof i.url === 'string') urls.push(i.url);
    }
  }
  const out = [];
  for (const u of urls) {
    let h = null;
    try { h = new URL(u).hostname; } catch { continue; }
    const { host } = hostDeEvidencia(h);
    if (host && !out.includes(host)) out.push(host);
  }
  return out;
}

const corre = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { encoding: 'utf8', maxBuffer: 64e6 }, (e, out) => (e ? rej(e) : res(out))));

/** Una página de la búsqueda de código de GitHub. Devuelve null si no se pudo preguntar. */
export async function paginaDeGitHub(consulta, pagina, { ghImpl = corre } = {}) {
  try {
    const out = await ghImpl('gh', ['api', '-X', 'GET', 'search/code', '-f', `q=${consulta}`, '-f', 'per_page=100', '-f', `page=${pagina}`]);
    const j = JSON.parse(out);
    return { total: Number(j.total_count) || 0, items: Array.isArray(j.items) ? j.items : [] };
  } catch {
    return null;
  }
}

/**
 * Busca candidatos. Devuelve { candidatos: Map<dominio, {fuentes, evidencias}>, archivos, fallas }.
 * `fallas` cuenta lo que no se pudo preguntar o bajar: una pasada con fallas NO es una pasada vacía.
 */
export async function buscar({ paginas = 2, ghImpl = corre, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const candidatos = new Map();
  let archivos = 0, fallas = 0, sinEndpoint = 0, descartados = 0;
  const suma = (dominio, fuente, evidencia) => {
    const e = candidatos.get(dominio) || { fuentes: [], evidencias: [] };
    if (!e.fuentes.includes(fuente)) e.fuentes.push(fuente);
    if (evidencia && !e.evidencias.includes(evidencia)) e.evidencias.push(evidencia);
    candidatos.set(dominio, e);
  };

  const vistos = new Set();
  const homepages = new Map();   // una consulta de metadatos por REPO, no por archivo
  for (const consulta of CONSULTAS) {
    for (let p = 1; p <= paginas; p++) {
      const r = await paginaDeGitHub(consulta, p, { ghImpl });
      if (!r) { fallas++; log(`  ? no se pudo preguntar: ${consulta} p${p}`); break; }
      log(`  ${consulta} p${p}: ${r.items.length} archivos (de ${r.total})`);
      for (const it of r.items) {
        const repo = it.repository?.full_name;
        const ruta = it.path;
        if (!repo || !ruta) continue;
        const clave = `${repo}/${ruta}`;
        if (vistos.has(clave)) continue;
        vistos.add(clave);
        archivos++;
        // 1) La tarjeta declara su endpoint. Es la evidencia más fuerte: la escribió su dueño.
        const crudo = `https://raw.githubusercontent.com/${encodeURIComponent(repo).replace(/%2F/g, '/')}/HEAD/${ruta.split('/').map(encodeURIComponent).join('/')}`;
        let tarjeta = null;
        try {
          const resp = await fetchImpl(crudo, { headers: { accept: 'application/json' } });
          if (resp.ok) tarjeta = JSON.parse(await resp.text());
        } catch { /* se cuenta abajo */ }
        if (!tarjeta) { fallas++; continue; }
        const hosts = hostsDeTarjeta(tarjeta);
        if (!hosts.length) sinEndpoint++;
        for (const h of hosts) suma(h, 'tarjeta-en-repo', it.html_url || crudo);
        // 2) El repo de Pages: el nombre del repositorio es el host donde ese `.well-known` se sirve.
        const pages = hostDePages(repo);
        if (pages) suma(pages, 'pages-del-repo', it.html_url || crudo);
        // 3) El `homepage` que el repo declara: el sitio que su dueño publica como suyo, y donde
        // vive el `.well-known/` de este archivo. Una llamada por repositorio, no por archivo.
        if (!homepages.has(repo)) {
          homepages.set(repo, null);
          try {
            const meta = JSON.parse(await ghImpl('gh', ['api', `repos/${repo}`]));
            if (typeof meta.homepage === 'string' && meta.homepage) {
              let h = null;
              try { h = new URL(meta.homepage.includes('://') ? meta.homepage : `https://${meta.homepage}`).hostname; } catch { h = null; }
              const { host } = hostDeEvidencia(h);
              if (host) homepages.set(repo, host);
            }
          } catch { fallas++; }
        }
        const hp = homepages.get(repo);
        if (hp) suma(hp, 'homepage-del-repo', `https://github.com/${repo}`);
      }
      if (r.items.length < 100) break;
    }
  }
  return { candidatos, archivos, fallas, sinEndpoint, descartados };
}

/**
 * El sitio de GitHub Pages de un repo de usuario u organización. NO es una deducción: en GitHub el
 * repositorio `i10s/i10s.github.io` SE SIRVE en `i10s.github.io`, así que el nombre del repo ES el
 * host. Sólo esa forma: un repo de proyecto se sirve bajo `<usuario>.github.io/<repo>`, y un
 * `.well-known` bajo una subruta no es el `.well-known` del host — ofrecerlo como candidato sería
 * mandar al descubridor a pedirle la tarjeta a un host que no es el de ese dueño.
 */
export function hostDePages(fullName) {
  const repo = String(fullName || '').split('/')[1] || '';
  if (!/^[A-Za-z0-9-]+\.github\.io$/.test(repo)) return null;
  return hostDeEvidencia(repo).host;
}

/** El padrón acumula: una evidencia no se pierde porque una pasada nueva no la haya vuelto a ver. */
export function leerPadron(ruta = PADRON) {
  try { return JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return { dominios: {} }; }
}

export function fundir(padron, candidatos, ahora = new Date().toISOString()) {
  let nuevos = 0;
  for (const [d, e] of candidatos) {
    const prev = padron.dominios[d];
    if (!prev) { nuevos++; padron.dominios[d] = { fuentes: [...e.fuentes], evidencias: e.evidencias.slice(0, 3), visto: ahora, estado: 'pendiente' }; continue; }
    for (const f of e.fuentes) if (!prev.fuentes.includes(f)) prev.fuentes.push(f);
    for (const ev of e.evidencias) if (prev.evidencias.length < 3 && !prev.evidencias.includes(ev)) prev.evidencias.push(ev);
    prev.visto = ahora;
  }
  return nuevos;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const a = process.argv.slice(2);
  const paginas = Number((a[a.indexOf('--paginas') + 1] || '').trim()) || 2;
  const seco = a.includes('--seco');
  console.log(`FUENTE DE DOMINIOS · ${paginas} página(s) por consulta${seco ? ' · seco' : ''}`);
  const r = await buscar({ paginas, log: (m) => console.log(m) });
  const padron = leerPadron();
  const antes = Object.keys(padron.dominios).length;
  const nuevos = fundir(padron, r.candidatos);
  if (!seco) {
    padron.actualizado = new Date().toISOString();
    fs.writeFileSync(PADRON, `${JSON.stringify(padron, null, 2)}\n`);
  }
  const estados = {};
  for (const e of Object.values(padron.dominios)) estados[e.estado] = (estados[e.estado] || 0) + 1;
  console.log('');
  console.log(`archivos leídos: ${r.archivos} · sin endpoint declarado: ${r.sinEndpoint} · no se pudo preguntar o bajar: ${r.fallas || 0}`);
  console.log(`candidatos de esta pasada: ${r.candidatos.size}`);
  console.log(`padrón: ${antes} -> ${Object.keys(padron.dominios).length} (${nuevos} nuevos)${seco ? ' [NO escrito]' : ''}`);
  console.log(`por estado: ${Object.entries(estados).map(([k, v]) => `${k}=${v}`).join(' · ') || '(vacío)'}`);
  if (r.fallas) console.log('OJO: hubo fallas. Esta pasada es un SUBCONJUNTO de lo publicado, no el total.');
}
