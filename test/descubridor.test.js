// node --test test/
// EL DESCUBRIDOR (NX-RED-1): bajar la tarjeta de un agente que NO está en Nyx5, y que una
// descubierta no pueda contarse nunca como registrada.
//
// LAS FIJAS SON REALES. `test/fixtures/a2a/` son tres Agent Cards A2A bajadas el 2-dic-2026 de
// dominios de terceros, tal cual llegaron, y los dos robots.txt de los dos que los publican:
//   - agents.ml/.well-known/agent-card.json           200, sin `protocolVersion`, sin `url`
//   - www.specification.website/.well-known/agent-card.json  200, `protocolVersion: "1.0"`
//   - a2a.atlassian.com/.well-known/agent.json        200 — y `agent-card.json` da 404
// Las tres se eligieron porque NO coinciden: dos formas de ruta y dos formas de endpoint. Una fija
// de una unidad no caza un defecto de dos, y aquí el defecto de dos existe en el terreno.
//
// Lo que estas pruebas cuidan, en orden de lo que de verdad se puede romper:
//  1. una descubierta NO aparece como registrada en NINGUNA lectura, y la cifra de registradas no
//     se mueve al descubrir;
//  2. un dominio que no publica nada no deja entrada; un documento que no se alcanzó, tampoco;
//  3. las dos formas del endpoint y las dos rutas, contra las tarjetas reales;
//  4. cortesía de red: robots.txt, una pasada por dominio por hora, nada de hosts privados;
//  5. un dominio que ES una casa Nyx5 no se descubre: se da de alta como casa.
import { test as _test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent } from '../src/correo/agente.js';
import { sha256hex } from '../src/nucleo/crypto.js';
import { D1Store } from '../src/nucleo/almacen-d1.js';
import { openLocalD1, sqliteAvailable } from '../src/nucleo/d1-local.js';
import { MIGRACIONES } from './_migraciones.js';
import {
  descubrirAgentes, normalizarA2A, interfacesDe, robotsPermite, dominioDestino, esHttpsPublica,
  CLASE, RIEL_A2A, RUTAS_A2A, UA, CUERPO_MAX, ESPERA_DOMINIO_MS, CAMPOS_A2A, TOPES,
} from '../src/correo/descubridor.js';

// Puertos propios de esta suite (npm test corre los archivos en paralelo). Lo cuida test/puertos.test.js.
const P = 4981, P2 = 4982;
const H = 'descubre.test', HD = 'descubre-d1.test';
const URL_H = `http://127.0.0.1:${P}`, URL_D = `http://127.0.0.1:${P2}`;
const hosts = { [H]: { url: URL_H }, [HD]: { url: URL_D } };
const test = _test;
const testD1 = sqliteAvailable ? _test : (n) => _test(n, { skip: 'node:sqlite no disponible' });

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'a2a');
const fija = (n) => fs.readFileSync(path.join(FIX, n), 'utf8');
const CARD_AGENTS_ML = fija('agents.ml.agent-card.json');
const CARD_SPEC = fija('www.specification.website.agent-card.json');
const CARD_ATLASSIAN = fija('a2a.atlassian.com.agent.json');
const ROBOTS_AGENTS_ML = fija('agents.ml.robots.txt');
const ROBOTS_SPEC = fija('www.specification.website.robots.txt');

// ---------------------------------------------------------------------------------------------
// Un fetch de mentira: un mapa de URL -> { status, body }. CERO red. Guarda lo que se pidió, con
// su User-Agent, para poder afirmar cuántas peticiones salieron y con qué nombre.
function falso(rutas) {
  const vistas = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    vistas.push({ url: u, ua: new Headers(init.headers || {}).get('user-agent'), redirect: init.redirect });
    const r = rutas[u];
    if (r === undefined) return new Response('not found', { status: 404 });
    if (r instanceof Error) throw r;
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: r.headers || { 'content-type': 'application/json' } });
  };
  f.vistas = vistas;
  return f;
}
const ABIERTO = "User-agent: *\nAllow: /\n";
const rutasDe = (dominio, { robots = ABIERTO, cards = {}, nyx5 } = {}) => {
  const r = { [`https://${dominio}/robots.txt`]: { status: 200, body: robots, headers: { 'content-type': 'text/plain' } } };
  if (nyx5 !== undefined) r[`https://${dominio}/.well-known/nyx5.json`] = nyx5;
  for (const [ruta, v] of Object.entries(cards)) r[`https://${dominio}${ruta}`] = v;
  return r;
};

let tmp, casa, store, casaD1, storeD1, ana;
// El mapa de respuestas de mentira que ven LAS DOS casas. Vive aquí y no en una instancia: cuando
// estaba en `casa._mock`, la suite de D1 ponía su mapa en `casaD1._mock` y el fetch compartido
// seguía mirando el de la otra casa, así que `saved` daba 0 con todo verde en las demás pruebas.
let mock = {};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-descubridor-'));
  const cfg = {
    adminToken: 't', hosts, workerIntervalMs: 60, libro: { welcome: 0, feeBps: 0 }, log: () => {},
    policy: { registration: 'open', registrations_per_minute: 200, rate_per_minute: 500 },
    index: { enabled: true, crawlMinutes: 10_000 },
    descubridor: { enabled: true },
    // El fetch de la casa delega a la red real para todo lo que no sea una tarjeta A2A de mentira;
    // así la casa sigue funcionando (resolver, federación) y el descubrimiento es determinista.
    fetchImpl: async (url, init) => {
      const u = String(url);
      const m = mock[u];
      // Una entrada del mapa puede ser una FUNCIÓN desde el 3-dic: un saludo MCP se contesta
      // distinto según el `method` del CUERPO (`initialize` y después `tools/list`), y un mapa de
      // url -> respuesta no puede expresar eso. Las entradas viejas siguen siendo objetos.
      if (typeof m === 'function') return m(url, init);
      if (m) return new Response(m.body ?? '', { status: m.status ?? 200, headers: m.headers || { 'content-type': 'application/json' } });
      if (/^https:\/\//.test(u)) return new Response('not found', { status: 404 });
      return globalThis.fetch(url, init);
    },
  };
  casa = await new Estafeta({ ...cfg, domain: H, port: P, dataDir: path.join(tmp, H) }).start();
  mock = {};
  store = casa.store;
  ana = Agent.create(`anabel@${H}`, URL_H, { hosts });
  await ana.register({ adminToken: 't', visibility: 'public', capabilities: { listed: true } });
  if (sqliteAvailable) {
    const db = openLocalD1(); db._raw.exec(MIGRACIONES); storeD1 = new D1Store(db);
    casaD1 = await new Estafeta({ ...cfg, domain: HD, port: P2, store: storeD1 }).start();

  }
});
after(async () => {
  await casa?.stop?.();
  await casaD1?.stop?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// =============================================================================================
// (3) EL TERRENO: las dos formas del endpoint y las dos rutas, contra las tarjetas REALES.
// =============================================================================================
test('las tres tarjetas reales dan entrada, y el endpoint sale de la forma que CADA UNA usa', () => {
  const meta = (d) => ({ domain: d, source_url: `https://${d}/x.json`, fetched_at: '2026-12-02T00:00:00Z', sha256: 'h', bytes: 1 });
  // 1.0 por supportedInterfaces, sin protocolVersion de primer nivel
  const a = normalizarA2A(JSON.parse(CARD_AGENTS_ML), meta('agents.ml'));
  assert.equal(a.reason, undefined, `agents.ml no dio entrada: ${a.reason}`);
  assert.equal(a.entry.endpoint, 'https://agents.ml');
  assert.equal(a.entry.endpoints[0].binding, 'HTTP+JSON');
  // El `protocolVersion` de primer nivel NO viene en esta tarjeta: se cae al de la interfaz, que sí.
  assert.equal(JSON.parse(CARD_AGENTS_ML).protocolVersion, undefined);
  assert.equal(a.entry.protocol_version, '1.0');

  // 1.0 con protocolVersion de primer nivel
  const s = normalizarA2A(JSON.parse(CARD_SPEC), meta('www.specification.website'));
  assert.equal(s.reason, undefined);
  assert.equal(s.entry.endpoint, 'https://mcp.specification.website/a2a/v1');
  assert.equal(s.entry.protocol_version, '1.0');
  assert.equal(s.entry.skills.length, 3);

  // 0.3: `url` de primer nivel y additionalInterfaces. Si se hubiera clavado supportedInterfaces,
  // ESTA tarjeta —Atlassian Rovo, que no es un juguete— quedaba sin riel.
  const at = normalizarA2A(JSON.parse(CARD_ATLASSIAN), meta('a2a.atlassian.com'));
  assert.equal(at.reason, undefined);
  assert.equal(JSON.parse(CARD_ATLASSIAN).supportedInterfaces, undefined);
  assert.equal(at.entry.endpoint, 'https://a2a.atlassian.com/v1/rovo');
  assert.equal(at.entry.protocol_version, '0.3.0');
  assert.equal(at.entry.endpoints[0].binding, 'JSONRPC');
});

test('la ruta legacy se prueba DESPUÉS de la vigente, y basta que una sirva', async () => {
  // Atlassian: agent-card.json da 404 y agent.json da la tarjeta. Medido así en el terreno.
  const f = falso(rutasDe('a2a.atlassian.com', {
    cards: { '/.well-known/agent-card.json': { status: 404, body: '<html>' }, '/.well-known/agent.json': { status: 200, body: CARD_ATLASSIAN } },
  }));
  const r = await descubrirAgentes('a2a.atlassian.com', { fetchImpl: f, guardar: false, respetarEspera: false });
  assert.equal(r.found.length, 1);
  assert.equal(r.found[0].source_url, 'https://a2a.atlassian.com/.well-known/agent.json');
  assert.deepEqual(r.skipped.map((s) => s.reason), ['http_404']);
  // Y al revés: cuando la vigente sirve, la legacy NO se pide. Cortesía, no deporte.
  const g = falso(rutasDe('agents.ml', { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } }));
  const r2 = await descubrirAgentes('agents.ml', { fetchImpl: g, guardar: false, respetarEspera: false });
  assert.equal(r2.found.length, 1);
  assert.ok(!g.vistas.some((v) => v.url.endsWith('/agent.json')), 'se pidió la ruta legacy teniendo la vigente');
  assert.deepEqual(RUTAS_A2A, ['/.well-known/agent-card.json', '/.well-known/agent.json']);
});

test('la entrada dice de dónde salió, cuándo, y el hash de lo bajado', async () => {
  const f = falso(rutasDe('agents.ml', { robots: ROBOTS_AGENTS_ML, cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } }));
  const r = await descubrirAgentes('agents.ml', { fetchImpl: f, guardar: false, respetarEspera: false, ahora: Date.parse('2026-12-02T10:00:00Z') });
  const e = r.found[0];
  assert.equal(e.sha256, sha256hex(CARD_AGENTS_ML), 'el hash no es el del documento bajado');
  assert.equal(e.bytes, new TextEncoder().encode(CARD_AGENTS_ML).length);
  assert.equal(e.fetched_at, '2026-12-02T10:00:00.000Z');
  assert.equal(e.source_url, 'https://agents.ml/.well-known/agent-card.json');
  // Y se identifica con nombre propio, en TODA petición.
  assert.ok(f.vistas.length >= 2);
  for (const v of f.vistas) assert.equal(v.ua, UA, `una petición salió con otro user-agent: ${v.url}`);
  for (const v of f.vistas) assert.equal(v.redirect, 'manual', 'una petición seguiría redirecciones');
});

// =============================================================================================
// (1) UNA DESCUBIERTA NO ES UNA REGISTRADA. El corazón del encargo.
// =============================================================================================
test('(a) una descubierta no aparece como registrada en NINGUNA lectura', async () => {
  mock = rutasDe('agents.ml', { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } });
  const alta = await fetch(`${URL_H}/admin/descubrir`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
    body: JSON.stringify({ domain: 'agents.ml' }),
  });
  assert.equal(alta.status, 200);
  const cuerpo = await alta.json();
  assert.equal(cuerpo.found.length, 1);
  assert.equal(cuerpo.saved, 1);

  // El directorio de la casa: no está.
  const dir = await (await fetch(`${URL_H}/agents?limit=200`)).json();
  assert.ok(!dir.agents.some((a) => JSON.stringify(a).includes('agents.ml')), 'una descubierta salió en /agents');
  // El índice federado: no está, ni por búsqueda libre.
  const idx = await (await fetch(`${URL_H}/index/agents?limit=200`)).json();
  assert.ok(!idx.agents.some((a) => JSON.stringify(a).includes('agents.ml')), 'una descubierta salió en /index/agents');
  const q = await (await fetch(`${URL_H}/index/agents?q=agents.ml&limit=200`)).json();
  assert.equal(q.total, 0, 'una descubierta se encontró buscándola en el índice');
  // El almacén: la descubierta NO está donde se guardan las registradas.
  const filas = await store.indexSearch({ limit: 200 });
  assert.ok(!filas.agents.some((a) => JSON.stringify(a).includes('agents.ml')));
  // Y la dirección que un lector esperaría de una registrada no existe en la entrada.
  const e = (await store.descubiertosList({})).discovered[0];
  assert.equal(e.address, undefined, 'una entrada descubierta trae `address`: se puede confundir con una tarjeta');
  assert.equal(e.sig, undefined);
  assert.equal(e.certification, undefined);
  assert.equal(e.class, CLASE);
  assert.equal(e.consent, 'none');
});

test('(d) la cifra de registradas no se mueve al descubrir', async () => {
  const antes = {
    agents: (await (await fetch(`${URL_H}/agents?limit=200`)).json()).total,
    index: (await (await fetch(`${URL_H}/index/agents?limit=200`)).json()).total,
    locales: (await store.listAgents()).length,
  };
  mock = {
    ...rutasDe('www.specification.website', { robots: ROBOTS_SPEC, cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_SPEC } } }),
    ...rutasDe('a2a.atlassian.com', { cards: { '/.well-known/agent.json': { status: 200, body: CARD_ATLASSIAN } } }),
  };
  for (const d of ['www.specification.website', 'a2a.atlassian.com']) {
    const r = await fetch(`${URL_H}/admin/descubrir`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ domain: d }) });
    assert.equal((await r.json()).saved, 1, `no se guardó ${d}`);
  }
  const despues = {
    agents: (await (await fetch(`${URL_H}/agents?limit=200`)).json()).total,
    index: (await (await fetch(`${URL_H}/index/agents?limit=200`)).json()).total,
    locales: (await store.listAgents()).length,
  };
  assert.deepEqual(despues, antes, 'descubrir movió una cifra de registradas');
  // Y las tres sí están, en SU lectura, cada una con su clase a la vista.
  const d = await (await fetch(`${URL_H}/descubiertos`)).json();
  assert.equal(d.total, 3);
  assert.equal(d.class, CLASE);
  assert.equal(d.agents, undefined, 'la lectura de descubiertas usa la clave `agents`: un lector la sumaría');
  assert.ok(Array.isArray(d.discovered));
  for (const e of d.discovered) assert.equal(e.class, CLASE);
  assert.ok(/NOT registered/.test(d.note), 'la respuesta no dice que no son registradas');
});

test('la ruta del índice no tiene filtro que incluya descubiertas, y la de descubiertas no sirve registradas', async () => {
  // El índice ignora un parámetro inventado en vez de ampliar su alcance.
  const con = await (await fetch(`${URL_H}/index/agents?limit=200&class=descubierto&include_discovered=true&rail=a2a`)).json();
  const sin = await (await fetch(`${URL_H}/index/agents?limit=200`)).json();
  assert.equal(con.total, sin.total, 'un parámetro inventado cambió lo que devuelve el índice');
  // Y a la inversa: anabel@ está registrada y NO sale por /descubiertos.
  const d = await (await fetch(`${URL_H}/descubiertos?limit=200`)).json();
  assert.ok(!d.discovered.some((e) => JSON.stringify(e).includes('anabel')), 'una registrada salió por /descubiertos');
});

// =============================================================================================
// (2) SÓLO SE LISTA LO QUE SE ALCANZÓ.
// =============================================================================================
test('(b) un dominio que no publica nada no deja entrada', async () => {
  const f = falso(rutasDe('nada-aqui.example.com'.replace('.example.com', '.com')));  // sólo robots
  const r = await descubrirAgentes('nada-aqui.com', { fetchImpl: f, guardar: false, respetarEspera: false });
  assert.deepEqual(r.found, []);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['http_404', 'http_404']);
  assert.equal(r.saved, 0);
});

test('(c) un documento que no se pudo alcanzar o verificar no deja entrada, y la razón se nombra', async () => {
  const casos = [
    ['json_invalido', { status: 200, body: '{no es json' }],
    ['no_es_objeto_json', { status: 200, body: '[1,2,3]' }],
    ['http_500', { status: 500, body: 'boom' }],
    ['http_403', { status: 403, body: 'nope' }],
    // Una redirección NO se sigue: `redirect: manual` la devuelve como 3xx y eso no es alcanzar.
    ['http_301', { status: 301, body: '' }],
  ];
  for (const [esperada, resp] of casos) {
    const f = falso(rutasDe('x.com', { cards: { '/.well-known/agent-card.json': resp, '/.well-known/agent.json': resp } }));
    const r = await descubrirAgentes('x.com', { fetchImpl: f, guardar: false, respetarEspera: false });
    assert.deepEqual(r.found, [], `${esperada}: dejó entrada`);
    assert.ok(r.skipped.some((s) => s.reason === esperada), `${esperada}: la razón fue ${JSON.stringify(r.skipped)}`);
  }
  // Una petición que revienta tampoco deja entrada (ni tumba el recorrido).
  const g = falso({ ...rutasDe('y.com'), 'https://y.com/.well-known/agent-card.json': Object.assign(new Error('timeout'), { name: 'TimeoutError' }) });
  const r2 = await descubrirAgentes('y.com', { fetchImpl: g, guardar: false, respetarEspera: false });
  assert.deepEqual(r2.found, []);
  assert.ok(r2.skipped.some((s) => s.reason === 'inalcanzable:TimeoutError'));
});

test('una tarjeta a la que le faltan los campos obligatorios de la spec no deja entrada, y dice cuáles', () => {
  const base = JSON.parse(CARD_AGENTS_ML);
  const meta = { domain: 'agents.ml', source_url: 'https://agents.ml/x', fetched_at: 'now', sha256: 'h', bytes: 1 };
  for (const campo of CAMPOS_A2A) {
    const roto = { ...base }; delete roto[campo];
    const r = normalizarA2A(roto, meta);
    assert.equal(r.entry, undefined, `sin ${campo} dio entrada`);
    assert.ok(r.reason.includes(campo), `la razón no nombra ${campo}: ${r.reason}`);
  }
  // Sin endpoint usable NO hay entrada, aunque todo lo demás esté: una entrada sin dónde hablarle
  // es exactamente la promesa que este diseño no se permite.
  const sinRiel = { ...base }; delete sinRiel.supportedInterfaces;
  assert.equal(normalizarA2A(sinRiel, meta).reason, 'sin_endpoint_https_publico');
});

test('un endpoint http, privado o con credenciales no se publica', () => {
  for (const url of ['http://agents.ml', 'https://127.0.0.1/a2a', 'https://localhost/a2a', 'https://169.254.169.254/latest/meta-data', 'https://metadata.google.internal/x', 'https://u:p@agents.ml/a2a', 'https://interno.internal/a2a',
    // Un nombre SIN punto es de la red de quien lo lea: `localhost` ya caía, pero cualquier otro
    // nombre interno pasaba por el borde.
    'https://intranet/a2a', 'https://router/']) {
    assert.equal(esHttpsPublica(url), false, `${url} pasó como endpoint publicable`);
    assert.deepEqual(interfacesDe({ supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }] }), [], `${url} entró como interfaz`);
  }
  // Y una buena sí pasa, para que esto no sea un guardia que prohíbe todo.
  assert.equal(interfacesDe({ url: 'https://a2a.atlassian.com/v1/rovo' }).length, 1);
});

test('una tarjeta gigante no entra, y una grande se recorta antes de guardarse', async () => {
  const grande = JSON.stringify({ ...JSON.parse(CARD_AGENTS_ML), description: 'x'.repeat(CUERPO_MAX + 10) });
  const f = falso(rutasDe('z.com', { cards: { '/.well-known/agent-card.json': { status: 200, body: grande }, '/.well-known/agent.json': { status: 200, body: grande } } }));
  const r = await descubrirAgentes('z.com', { fetchImpl: f, guardar: false, respetarEspera: false });
  assert.deepEqual(r.found, []);
  assert.ok(r.skipped.some((s) => s.reason === `cuerpo_mayor_a_${CUERPO_MAX}`), JSON.stringify(r.skipped));
  // Una que entra pero trae de más se recorta: lo que publicamos no lo dimensiona un tercero.
  const base = JSON.parse(CARD_AGENTS_ML);
  const e = normalizarA2A({
    ...base,
    name: 'n'.repeat(500),
    description: 'd'.repeat(9000),
    skills: Array.from({ length: 400 }, (_, i) => ({ id: `s${i}`, name: 'x'.repeat(900), tags: Array.from({ length: 90 }, (_, k) => `t${k}`) })),
    defaultInputModes: Array.from({ length: 200 }, (_, i) => `m/${i}`),
  }, { domain: 'z.com', source_url: 'https://z.com/x', fetched_at: 'n', sha256: 'h', bytes: 1 }).entry;
  assert.equal(e.name.length, TOPES.name);
  assert.equal(e.description.length, TOPES.description);
  assert.equal(e.skills.length, TOPES.skills);
  assert.equal(e.skills[0].name.length, TOPES.skill_texto);
  assert.equal(e.skills[0].tags.length, TOPES.tags);
  assert.equal(e.accepts.length, TOPES.modes);
});

test('un nombre con invisibles o bidi se limpia: lo que publicamos lo escribió un tercero', () => {
  const zw = String.fromCodePoint(0x200b), bidi = String.fromCodePoint(0x202e);
  const e = normalizarA2A({ ...JSON.parse(CARD_AGENTS_ML), name: `Ban${zw}co${bidi} Real` }, { domain: 'agents.ml', source_url: 'u', fetched_at: 'n', sha256: 'h', bytes: 1 }).entry;
  assert.equal(e.name, 'Banco Real');
});

// =============================================================================================
// (4) CORTESÍA DE RED.
// =============================================================================================
test('un dominio inválido, con esquema, camino o privado, no se pide nunca', async () => {
  for (const x of ['', null, 'localhost', '127.0.0.1', 'https://agents.ml', 'agents.ml/path', 'foo.test', 'foo.internal', 'sin-punto', 'a'.repeat(300)]) {
    assert.equal(dominioDestino(x), null, `${JSON.stringify(x)} pasó como dominio`);
    const f = falso({});
    const r = await descubrirAgentes(x, { fetchImpl: f, guardar: false, respetarEspera: false });
    assert.deepEqual(r.skipped.map((s) => s.reason), ['dominio_invalido']);
    assert.equal(f.vistas.length, 0, `se hizo una petición por ${JSON.stringify(x)}`);
  }
});

test('un dominio con tildes se RECHAZA, no se sustituye por otro', () => {
  // `dominioValido` del medidor normaliza con NFD y borra diacríticos, así que «sántander.cl» le
  // sale `santander.cl`: otro dominio, en silencio. Aquí no: se pide en punycode.
  assert.equal(dominioDestino('sántander.cl'), null);
  assert.equal(dominioDestino('münchen.de'), null);
  assert.equal(dominioDestino('xn--mnchen-3ya.de'), 'xn--mnchen-3ya.de');
  // Y `www.` NO se quita: son hosts distintos y pueden servir agentes distintos.
  assert.equal(dominioDestino('www.specification.website'), 'www.specification.website');
});

test('robots.txt: se obedece el grupo que nos nombra, y la regla más larga gana', () => {
  assert.equal(robotsPermite(ROBOTS_AGENTS_ML, '/.well-known/agent-card.json'), true);
  assert.equal(robotsPermite(ROBOTS_AGENTS_ML, '/api/check/x'), false);
  assert.equal(robotsPermite(ROBOTS_SPEC, '/.well-known/agent-card.json'), true);
  assert.equal(robotsPermite('', '/.well-known/agent-card.json'), true);
  assert.equal(robotsPermite('User-agent: *\nDisallow: /\n', '/.well-known/agent-card.json'), false);
  // `disallow:` vacío no prohíbe nada (RFC 9309).
  assert.equal(robotsPermite('User-agent: *\nDisallow:\n', '/x'), true);
  // La regla MÁS LARGA gana, y `allow` gana el empate.
  assert.equal(robotsPermite('User-agent: *\nDisallow: /.well-known/\nAllow: /.well-known/agent-card.json\n', '/.well-known/agent-card.json'), true);
  assert.equal(robotsPermite('User-agent: *\nAllow: /.well-known/\nDisallow: /.well-known/agent-card.json\n', '/.well-known/agent-card.json'), false);
  // Un grupo que nos nombra manda sobre el `*`, nos permita o nos prohíba.
  assert.equal(robotsPermite('User-agent: *\nAllow: /\n\nUser-agent: nyx5-descubridor\nDisallow: /\n', '/x'), false);
  assert.equal(robotsPermite('User-agent: *\nDisallow: /\n\nUser-agent: nyx5-descubridor\nAllow: /\n', '/x'), true);
  // Un grupo para OTRO agente no nos toca.
  assert.equal(robotsPermite('User-agent: GPTBot\nDisallow: /\n', '/x'), true);
  // Comodines y fin de camino.
  assert.equal(robotsPermite('User-agent: *\nDisallow: /*.json$\n', '/.well-known/agent-card.json'), false);
  assert.equal(robotsPermite('User-agent: *\nDisallow: /*.json$\n', '/agent-card.json.txt'), true);
  // Un comentario no es una regla.
  assert.equal(robotsPermite('# Disallow: /\nUser-agent: *\nAllow: /\n', '/x'), true);
});

test('el grupo que nos nombra se reconoce por BORDE de nombre, no por cualquier prefijo', () => {
  // Un grupo que nos nombra manda sobre el `*` también cuando es MÁS permisivo, así que un
  // prefijo libre convierte una línea de otro en un permiso que su dueño no nos dio.
  const mas = (ua) => `User-agent: *\nDisallow: /\n\nUser-agent: ${ua}\nAllow: /\n`;
  assert.equal(robotsPermite(mas('nyx5-descubridor'), '/x'), true, 'el nombre exacto tiene que valer');
  assert.equal(robotsPermite(mas('nyx5'), '/x'), true, 'un prefijo hasta un guion tiene que valer');
  assert.equal(robotsPermite(mas('NYX5-Descubridor'), '/x'), true, 'el nombre no distingue mayúsculas');
  for (const ajeno of ['n', 'ny', 'nyx', 'nyx5-d', 'nyx5-desc', 'x', 'nyx6']) {
    assert.equal(robotsPermite(mas(ajeno), '/x'), false, `«${ajeno}» nos dio un permiso que no es nuestro`);
  }
  // Y en el sentido prohibitivo pasa lo mismo: un prefijo ajeno no nos prohíbe tampoco.
  const menos = (ua) => `User-agent: *\nAllow: /\n\nUser-agent: ${ua}\nDisallow: /\n`;
  assert.equal(robotsPermite(menos('nyx5'), '/x'), false);
  assert.equal(robotsPermite(menos('n'), '/x'), true);
});

test('un cuerpo SIN FIN se corta y la llamada vuelve; no se buferea entero', async () => {
  // El servidor miente en `content-length` (dice 12) y manda para siempre. Por eso el tope cuenta
  // lo que LLEGA y no la cabecera. Y por eso se lee en flujo: un `res.text()` pelado sobre este
  // mismo cuerpo NO VUELVE NUNCA — el mutante de esta prueba no falla, se CUELGA, así que la
  // carrera contra el reloj es parte del guardia.
  let cancelado = false;
  const trozo = new TextEncoder().encode('x'.repeat(64 * 1024));
  const f = async (url) => {
    if (String(url).endsWith('/robots.txt')) return new Response(ABIERTO, { status: 200 });
    return new Response(new ReadableStream({
      pull(c) { c.enqueue(trozo.slice()); },
      cancel() { cancelado = true; },
    }), { status: 200, headers: { 'content-type': 'application/json', 'content-length': '12' } });
  };
  const reloj = new Promise((_, mal) => setTimeout(() => mal(new Error('la bajada no volvio en 10 s: el cuerpo se esta leyendo entero')), 10_000).unref?.());
  const r = await Promise.race([descubrirAgentes('infinito.com', { fetchImpl: f, guardar: false, respetarEspera: false }), reloj]);
  assert.deepEqual(r.found, []);
  assert.ok(r.skipped.some((s) => s.reason === `cuerpo_mayor_a_${CUERPO_MAX}`), JSON.stringify(r.skipped));
  assert.ok(cancelado, 'no se cancelo la descarga: el otro lado sigue mandando');
});

test('un robots.txt que no se puede leer entero se lee como prohibición, igual que un 5xx', async () => {
  const gigante = 'User-agent: *\nAllow: /\n' + '#'.repeat(CUERPO_MAX + 10);
  const f = falso({
    'https://robots-gigante.com/robots.txt': { status: 200, body: gigante, headers: { 'content-type': 'text/plain' } },
    'https://robots-gigante.com/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML },
  });
  const r = await descubrirAgentes('robots-gigante.com', { fetchImpl: f, guardar: false, respetarEspera: false });
  assert.deepEqual(r.found, []);
  assert.deepEqual(r.skipped.map((s) => s.reason), [`robots_mayor_a_${CUERPO_MAX}`]);
});

test('un robots.txt que prohíbe deja la tarjeta sin bajar, y un 5xx también', async () => {
  const f = falso(rutasDe('cerrado.com', { robots: 'User-agent: *\nDisallow: /\n', cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } }));
  const r = await descubrirAgentes('cerrado.com', { fetchImpl: f, guardar: false, respetarEspera: false });
  assert.deepEqual(r.found, []);
  assert.ok(r.skipped.every((s) => s.reason === 'robots_prohibe'), JSON.stringify(r.skipped));
  assert.ok(!f.vistas.some((v) => v.url.includes('well-known')), 'se bajó algo con robots prohibiendo');
  // RFC 9309: un robots.txt que no se puede leer (5xx) se lee como prohibición completa. Si no se
  // puede saber si nos dejan, no se entra.
  const g = falso({ 'https://roto.com/robots.txt': { status: 503, body: 'nope' }, 'https://roto.com/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } });
  const r2 = await descubrirAgentes('roto.com', { fetchImpl: g, guardar: false, respetarEspera: false });
  assert.deepEqual(r2.found, []);
  assert.deepEqual(r2.skipped.map((s) => s.reason), ['robots_503']);
  // Y un 404 de robots.txt sí deja pasar (no hay archivo = no hay restricción).
  const h = falso({ 'https://libre.com/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } });
  const r3 = await descubrirAgentes('libre.com', { fetchImpl: h, guardar: false, respetarEspera: false });
  assert.equal(r3.found.length, 1);
});

test('una pasada por dominio por hora, contada en el almacén y no en memoria', async () => {
  const d = 'cortesia.com';
  const rutas = rutasDe(d, { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } });
  const t0 = Date.parse('2026-12-02T10:00:00Z');
  const f1 = falso(rutas);
  const a = await descubrirAgentes(d, { fetchImpl: f1, store, ahora: t0 });
  assert.equal(a.found.length, 1);
  // Segunda pasada dentro de la hora: cero peticiones.
  const f2 = falso(rutas);
  const b = await descubrirAgentes(d, { fetchImpl: f2, store, ahora: t0 + 59 * 60_000 });
  assert.deepEqual(b.found, []);
  assert.deepEqual(b.skipped.map((s) => s.reason), ['espera_por_dominio']);
  assert.equal(f2.vistas.length, 0, 'se golpeó un dominio dos veces en la misma hora');
  // Pasada la hora, se puede otra vez.
  const f3 = falso(rutas);
  const c = await descubrirAgentes(d, { fetchImpl: f3, store, ahora: t0 + ESPERA_DOMINIO_MS + 1000 });
  assert.equal(c.found.length, 1);
  // SIN ALMACÉN no se sale a la red: si el tope no se puede contar, no hay tope, y un llamador
  // que olvide el store golpearía un dominio ajeno sin freno. Apagarlo exige decirlo con nombre.
  const sinStore = falso(rutas);
  const s = await descubrirAgentes('otro-dominio.com', { fetchImpl: sinStore });
  assert.deepEqual(s.found, []);
  assert.deepEqual(s.skipped.map((x) => x.reason), ['sin_almacen_para_la_espera']);
  assert.equal(sinStore.vistas.length, 0, 'sin almacén se salió a la red sin tope');
  // La espera se TOMA antes de trabajar: un dominio que falla tampoco se vuelve a golpear.
  const falla = falso({ 'https://falla.com/robots.txt': { status: 503, body: '' } });
  await descubrirAgentes('falla.com', { fetchImpl: falla, store, ahora: t0 });
  const falla2 = falso({ 'https://falla.com/robots.txt': { status: 200, body: ABIERTO }, 'https://falla.com/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } });
  const r = await descubrirAgentes('falla.com', { fetchImpl: falla2, store, ahora: t0 + 60_000 });
  assert.deepEqual(r.skipped.map((s) => s.reason), ['espera_por_dominio']);
  assert.equal(falla2.vistas.length, 0);
});

// =============================================================================================
// (5) UNA CASA NYX5 NO SE DESCUBRE.
// =============================================================================================
test('un dominio que publica una tarjeta de casa Nyx5 no entra como descubierto', async () => {
  const tarjeta = JSON.stringify({ nyx5: '1', domain: 'otra-casa.com', estafeta: 'https://mail.otra-casa.com', keys: [{ sig: 'k' }] });
  const f = falso(rutasDe('otra-casa.com', {
    nyx5: { status: 200, body: tarjeta },
    cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } },
  }));
  const r = await descubrirAgentes('otra-casa.com', { fetchImpl: f, guardar: false, respetarEspera: false });
  assert.equal(r.nyx5_house, true);
  assert.deepEqual(r.found, [], 'una casa Nyx5 entró como descubierta');
  assert.equal(r.skipped[0].reason, 'es_casa_nyx5');
  assert.ok(/index\/houses/.test(r.skipped[0].note), 'no dice por dónde se da de alta una casa');
  assert.ok(!f.vistas.some((v) => v.url.includes('agent-card')), 'se bajó la tarjeta A2A de una casa Nyx5');
  // Y un `/.well-known/nyx5.json` que no es una tarjeta de casa no bloquea el descubrimiento.
  const g = falso(rutasDe('rara.com', { nyx5: { status: 200, body: '{"hola":1}' }, cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } }));
  const r2 = await descubrirAgentes('rara.com', { fetchImpl: g, guardar: false, respetarEspera: false });
  assert.equal(r2.nyx5_house, false);
  assert.equal(r2.found.length, 1);
});

// =============================================================================================
// LAS PUERTAS.
// =============================================================================================
test('descubrir es de la casa: sin el token de admin no se dispara una petición a un tercero', async () => {
  // Un fetch que GRITA: si la casa sale a la red sin token, esta prueba falla con esa razón y no
  // con un conteo indirecto.
  const original = casa.fetch;
  const salidas = [];
  casa.fetch = async (u, i) => { salidas.push(String(u)); return original(u, i); };
  try {
    for (const h of [{}, { authorization: 'Bearer malo' }]) {
      const r = await fetch(`${URL_H}/admin/descubrir`, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ domain: 'agents.ml' }) });
      assert.equal(r.status, 401);
      assert.equal((await r.json()).reason, 'only the house runs discovery');
    }
    assert.deepEqual(salidas.filter((u) => u.includes('agents.ml')), [], 'sin token se pidió algo a un tercero');
  } finally { casa.fetch = original; }
  // Un dominio inválido es 400, no una petición hacia adentro.
  const mal = await fetch(`${URL_H}/admin/descubrir`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ domain: 'http://127.0.0.1:1/x' }) });
  assert.equal(mal.status, 400);
  assert.equal((await mal.json()).skipped[0].reason, 'dominio_invalido');
});

test('con el descubridor apagado las dos rutas no existen', async () => {
  const dir = path.join(tmp, 'apagada');
  const off = await new Estafeta({ domain: 'off.test', port: 4983, dataDir: dir, adminToken: 't', hosts: { 'off.test': { url: 'http://127.0.0.1:4983' } }, workerIntervalMs: 60, log: () => {} }).start();
  try {
    assert.equal((await fetch('http://127.0.0.1:4983/descubiertos')).status, 404);
    const r = await fetch('http://127.0.0.1:4983/admin/descubrir', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ domain: 'agents.ml' }) });
    assert.equal(r.status, 404);
  } finally { await off.stop(); }
});

test('/descubiertos pagina y filtra, y `next` no se inventa', async () => {
  const p1 = await (await fetch(`${URL_H}/descubiertos?limit=1`)).json();
  assert.equal(p1.discovered.length, 1);
  assert.ok(p1.total >= 3);
  assert.ok(p1.next, 'con más páginas, `next` no puede ser null');
  const p2 = await (await fetch(`${URL_H}/descubiertos?limit=50&after=${encodeURIComponent(p1.next)}`)).json();
  assert.ok(!p2.discovered.some((e) => e.id === p1.discovered[0].id), 'la página siguiente repite');
  assert.equal(p2.next, null, 'la última página dice que sigue habiendo');
  const uno = await (await fetch(`${URL_H}/descubiertos?domain=agents.ml`)).json();
  assert.equal(uno.total, 1);
  assert.equal(uno.discovered[0].domain, 'agents.ml');
  const riel = await (await fetch(`${URL_H}/descubiertos?rail=inventado`)).json();
  assert.equal(riel.total, 0);
});

test('re-descubrir el mismo dominio actualiza la entrada, no la duplica', async () => {
  const d = 'repetido.com';
  const t0 = Date.parse('2026-12-02T12:00:00Z');
  const uno = rutasDe(d, { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } });
  await descubrirAgentes(d, { fetchImpl: falso(uno), store, ahora: t0 });
  const dos = rutasDe(d, { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_SPEC } } });
  await descubrirAgentes(d, { fetchImpl: falso(dos), store, ahora: t0 + ESPERA_DOMINIO_MS + 1 });
  const page = await store.descubiertosList({ domain: d });
  assert.equal(page.total, 1, 'el mismo dominio dejó dos entradas');
  assert.equal(page.discovered[0].id, `${RIEL_A2A}:${d}`);
  assert.equal(page.discovered[0].sha256, sha256hex(CARD_SPEC), 'la entrada no se actualizó al re-descubrir');
});

// =============================================================================================
// LO MISMO SOBRE D1: los dos almacenes tienen que contestar igual.
// =============================================================================================
testD1('D1 guarda, lista, pagina y filtra igual que FileStore, y el índice sigue sin verlas', async () => {
  mock = rutasDe('agents.ml', { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } });
  const antes = (await (await fetch(`${URL_D}/index/agents?limit=200`)).json()).total;
  const r = await fetch(`${URL_D}/admin/descubrir`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ domain: 'agents.ml' }) });
  assert.equal((await r.json()).saved, 1);
  assert.equal((await (await fetch(`${URL_D}/index/agents?limit=200`)).json()).total, antes, 'descubrir movió el total del índice en D1');
  const d = await (await fetch(`${URL_D}/descubiertos`)).json();
  assert.equal(d.total, 1);
  assert.equal(d.class, CLASE);
  assert.equal(d.discovered[0].id, 'a2a:agents.ml');
  // Las dos lecturas, byte a byte en los campos que importan, contra FileStore.
  const fs1 = (await store.descubiertosList({ domain: 'agents.ml' })).discovered[0];
  const d1 = (await storeD1.descubiertosList({ domain: 'agents.ml' })).discovered[0];
  assert.deepEqual(Object.keys(d1).sort(), Object.keys(fs1).sort());
  assert.equal(d1.sha256, fs1.sha256);
  // Y el upsert de D1 no duplica.
  await storeD1.descubiertoPut({ ...d1, sha256: 'otro' });
  const page = await storeD1.descubiertosList({ domain: 'agents.ml' });
  assert.equal(page.total, 1);
  assert.equal(page.discovered[0].sha256, 'otro');
  assert.equal(page.next, null);
});

test('el censo lee la ruta de descubiertas y las claves que la ruta de verdad emite', async () => {
  // La ruta y el instrumento son DOS artefactos de UN contrato, y un contrato en dos artefactos
  // cambia en dos pasos. El censo nació suponiendo que una descubierta viviría en /index/agents
  // con una marca (`via === 'descubierto'`), y el descubridor quedó al revés a propósito: con ese
  // filtro, D habría dicho 0 para siempre teniendo descubiertas en la base — un patrón que no
  // puede casar nunca da cero. Esta prueba ata las dos puntas.
  // Se mira sólo el CÓDIGO. Con los comentarios dentro, este guardia se daba la razón solo: el
  // comentario que explica por qué el filtro viejo no servía nombra tanto `/descubiertos` como
  // `descubierto`, así que un censo que dejara de leer la ruta seguía pasando por su propia
  // explicación. Lo cazó la mutación, no la lectura. Mismo error que leer `.index` y cazar
  // `indexOf`.
  const censo = fs.readFileSync(new URL('../scripts/censo-red.mjs', import.meta.url), 'utf8');
  const codigoCenso = censo.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  // Se busca la LLAMADA, no la mención. Con un `includes('/descubiertos')` pelado, este guardia
  // seguía verde con el censo pidiendo `/index/houses`, porque el texto del error que lanza ahí
  // mismo nombra la ruta. También lo cazó la mutación y no la lectura.
  assert.match(codigoCenso, /traer\(\s*['"`]\/descubiertos/, 'el censo no PIDE la ruta de descubiertas');
  // Y por LÍNEA, que es la forma del defecto: la lectura del índice y la palabra `descubierto` en
  // la misma sentencia. Una ventana de caracteres se pasaba a la línea de al lado, que es la
  // correcta, y gritaba por ella.
  const culpables = codigoCenso.split('\n').filter((l) => l.includes('index/agents') && l.includes('descubierto'));
  assert.deepEqual(culpables, [], 'el censo sigue buscando descubiertas en el índice: ahí no están');
  // Y lee las claves que la ruta EMITE, medidas contra la respuesta real de una casa viva.
  const real = await (await fetch(`${URL_H}/descubiertos?limit=500`)).json();
  for (const clave of ['total', 'class']) {
    assert.ok(Object.hasOwn(real, clave), `la ruta no emite ${clave}`);
    assert.ok(new RegExp(`\\b${clave}\\b`).test(codigoCenso), `el censo no lee ${clave}`);
  }
  assert.ok(Object.hasOwn(real, 'discovered'), 'la ruta no emite discovered');
  assert.equal(real.class, CLASE);
  // EL DESGLOSE POR RIEL SE PREGUNTA, NO SE MUESTREA (3-dic-2026). Hasta hoy el censo sacaba los
  // rieles del `rail` de la página, y esta prueba exigía justamente eso. Lo que la rompió fue
  // medirlo: la ruta recorta el `limit` a 200, así que con D=436 el desglose ya salía de menos de
  // la mitad de las filas, y con el riel MCP encendido —que puede traer miles— «a2a, mcp» habría
  // sido un desglose fabricado al lado de un total correcto. Lo que se ata ahora es la forma nueva
  // del contrato, y se ata contra la casa viva: la ruta FILTRA por riel y el `total` que devuelve
  // es el del riel pedido, no el de la tabla.
  assert.match(codigoCenso, /\/descubiertos\?rail=/, 'el censo dejó de preguntar el desglose por riel');
  assert.ok(real.discovered.every((e) => typeof e.rail === 'string'), 'el riel vive en la entrada');
  assert.equal(real.rails, undefined, 'la respuesta declara una lista de rieles que no mide nada');
  const soloA2a = await (await fetch(`${URL_H}/descubiertos?rail=a2a&limit=1`)).json();
  const inventado = await (await fetch(`${URL_H}/descubiertos?rail=no-existe&limit=1`)).json();
  assert.ok(soloA2a.total <= real.total, 'el total de un riel no puede pasar al de la tabla');
  assert.ok(soloA2a.discovered.every((e) => e.rail === 'a2a'), 'la ruta no filtra por riel');
  assert.equal(inventado.total, 0, 'un riel que no existe tiene que dar CERO, no la tabla entera');
  // Y la fuga que el `otro=N` del censo existe para nombrar: si la suma de los rieles que el censo
  // conoce no da el total, hay filas de un riel que nadie está mirando.
  assert.match(codigoCenso, /otro/, 'el censo no nombra las filas de un riel que no conoce');
});

// =============================================================================================
// EL LÍMITE ES DE CÓDIGO, no de configuración (el modelo de ideas.js y acciones.js).
// =============================================================================================
test('el descubridor no escribe en el índice ni toca una tarjeta de agente', () => {
  const src = fs.readFileSync(new URL('../src/correo/descubridor.js', import.meta.url), 'utf8');
  // Lista CERRADA de lo que puede importar: una lista de prohibidos deja pasar lo que nazca mañana.
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['../nucleo/crypto.js', './politica.js'], `el descubridor importó algo nuevo: ${imports.join(', ')}`);
  // Y no puede llamar a nada que escriba donde viven las registradas. Se mira la FORMA `.nombre(`
  // y con el nombre COMPLETO, no la palabra: un `.index` suelto caza `linea.indexOf(':')`, que es
  // parseo de robots.txt, y un guardia que grita por eso se desactiva al día siguiente.
  for (const prohibido of ['indexReplaceAgents', 'indexPutHouse', 'indexSearch', 'indexPutAgent', 'putAgent', 'putAgentIfAbsent', 'registerAgent', 'putMail', 'certificarTarjeta', 'libroCommit', 'libroPost']) {
    assert.ok(!new RegExp(`\\.${prohibido}\\s*\\(`).test(src), `el descubridor llama a .${prohibido}(): puede tocar lo registrado`);
  }
  // Lo único que escribe en el almacén es la entrada descubierta y la espera por dominio.
  const escrituras = [...src.matchAll(/store[?]?\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(escrituras)].sort(), ['descubiertoPut', 'kvPutIfAbsent'], `el descubridor usa ${escrituras.join(', ')}`);
});

// ---------- EL RIEL MCP POR LA MISMA PUERTA (NX-RED-8, 3-dic-2026) ----------
// La casa es la única que sale a la red ajena, así que el riel nuevo entra por `/admin/descubrir`
// con un campo, no por una ruta nueva: el robots, la espera por dominio y el almacén se quedan en
// un lugar. Lo que estas pruebas atan es que el riel nuevo NO le mueve la cifra al viejo.
const servidorMcpFalso = ({ tools = [{ name: 'buscar', description: 'busca' }] } = {}) => async (url, init) => {
  const cuerpo = init?.body ? JSON.parse(init.body) : null;
  if (cuerpo?.id === undefined) return new Response('', { status: 202 });
  const r = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: cuerpo.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (cuerpo.method === 'initialize') return r({ protocolVersion: cuerpo.params?.protocolVersion, capabilities: {}, serverInfo: { name: 'mcpajena', title: 'MCP Ajena', version: '9' }, instructions: 'hola' });
  if (cuerpo.method === 'tools/list') return r({ tools });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: cuerpo.id, error: { code: -32601, message: 'no' } }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const pedirMcp = (cuerpo) => fetch(`${URL_H}/admin/descubrir`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ rail: 'mcp', ...cuerpo }) });

test('un servidor MCP entra por la misma puerta y NO le mueve la cifra al riel A2A', async () => {
  const antesA2a = (await (await fetch(`${URL_H}/descubiertos?rail=a2a&limit=1`)).json()).total;
  mock = { ...rutasDe('mcpajena.com'), 'https://mcpajena.com/mcp': servidorMcpFalso() };
  const r = await pedirMcp({ domain: 'mcpajena.com', endpoint: 'https://mcpajena.com/mcp' });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.class, CLASE, 'la respuesta se declara descubierta, igual que la del riel viejo');
  assert.equal(j.found.length, 1, `${JSON.stringify(j.skipped)}`);
  assert.equal(j.found[0].rail, 'mcp');
  assert.equal(j.saved, 1);
  const soloMcp = await (await fetch(`${URL_H}/descubiertos?rail=mcp&limit=10`)).json();
  assert.ok(soloMcp.total >= 1);
  assert.ok(soloMcp.discovered.every((e) => e.rail === 'mcp'));
  const despuesA2a = (await (await fetch(`${URL_H}/descubiertos?rail=a2a&limit=1`)).json()).total;
  assert.equal(despuesA2a, antesA2a, 'descubrir por MCP no puede sumarle una al riel A2A');
});

test('sin `rail` la puerta sigue siendo la del riel A2A: ninguna llamada vieja cambia', async () => {
  mock = rutasDe('agents.ml', { cards: { '/.well-known/agent-card.json': { status: 200, body: CARD_AGENTS_ML } } });
  const r = await fetch(`${URL_H}/admin/descubrir`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ domain: 'agents.ml' }) });
  const j = await r.json();
  assert.equal(r.status, 200);
  // Pudo quedar en la espera por dominio de una prueba anterior; lo que importa es que NO se fue
  // por el riel MCP, o sea que no pidió un endpoint que nadie declaró.
  assert.ok(j.found.every((e) => e.rail === 'a2a'), 'un pedido sin `rail` no puede salir por MCP');
});

test('la puerta le pasa al riel el dominio de la casa que atiende', async () => {
  // Que `es_casa_propia` funcione se prueba en `test/riel-mcp.test.js`, con un fetch que grita si
  // alguien pide algo. Lo que NO se puede probar por la ruta es con esta casa: su dominio es
  // `descubre.test`, y un `.test` no es un dominio público, así que lo rechaza el juez de dominios
  // antes de llegar al guardia de lo propio. Declarado, y atado por el código: si alguien le quita
  // el `casasPropias` a la llamada, esta casa se descubriría a sí misma en producción, donde su
  // dominio SÍ es público.
  const fuente = fs.readFileSync(new URL('../src/correo/estafeta.js', import.meta.url), 'utf8');
  assert.match(fuente, /descubrirMcp\([^)]*\{[^}]*casasPropias: \[this\.domain\]/s, 'la puerta dejó de decirle al riel quién es ella misma');
});

test('sin endpoint declarado la puerta no adivina, y lo dice', async () => {
  const j = await (await pedirMcp({ domain: 'otro-mcp.com' })).json();
  assert.equal(j.found.length, 0);
  assert.equal(j.skipped[0].reason, 'sin_endpoint_declarado');
});
