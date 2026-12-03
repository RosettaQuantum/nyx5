// Nyx5/1 — LA FUENTE DE DOMINIOS (NX-RED-3).
//
// Los casos NO son inventados: salen de la primera pasada real contra la búsqueda de código de
// GitHub (2-dic-2026) y de las tres tarjetas A2A reales que ya viven en `test/fixtures/a2a/`. Lo
// que se fija es la disciplina de la pieza, que es lo único que la hace valer algo: sólo entra un
// host que alguien publicó literalmente, y una pasada con fallas NO se reporta como vacía.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostDeEvidencia, hostsDeTarjeta, hostDePages, buscar, fundir, PLANTILLA, CONSULTAS, ANCLADA } from '../scripts/fuente-de-dominios.mjs';
import { leerD, sembrar, correrLote } from '../scripts/sembrar-descubrimiento.mjs';
import { dominioValido } from '../src/correo/medidor.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'a2a');
const tarjeta = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));

test('un host sólo entra si lo publicó alguien: lo nuestro, lo compartido y las plantillas quedan fuera', () => {
  // Los tres salieron de la pasada real: un repo con la tarjeta apuntando a localhost, otro
  // apuntando a github.com, y un README de ejemplo con `agent.example`.
  assert.equal(hostDeEvidencia('localhost').host, null);
  assert.equal(hostDeEvidencia('github.com').host, null, 'un host que sirve los archivos de todo el mundo no es el sitio de nadie');
  assert.equal(hostDeEvidencia('agent.example').host, null);
  assert.equal(hostDeEvidencia('your-domain.com').host, null);
  assert.equal(hostDeEvidencia('{host}').host, null);
  assert.equal(hostDeEvidencia('192.168.1.1').host, null, 'una IP no es un dominio con dueño publicado');
  // LO PROPIO SE LISTA: el censo del 2-dic dio 31 «externas» que eran todas nuestras.
  assert.equal(hostDeEvidencia('nyx5.com').host, null);
  assert.equal(hostDeEvidencia('b.nyx5.com').host, null);
  // Y los que SÍ, tal como los declararon sus dueños.
  assert.equal(hostDeEvidencia('api.moltrust.ch').host, 'api.moltrust.ch');
  assert.equal(hostDeEvidencia('ztds.ai').host, 'ztds.ai');
});

test('las tildes NO se borran antes de comprobar: se pide punycode (la misma lección que el medidor)', () => {
  // 2-dic-2026: `dominioValido` borraba los diacríticos ANTES del chequeo ASCII, así que
  // `sántander.cl` entraba como `santander.cl` —OTRO dominio—. Aquí la misma puerta, y se comprueba
  // que las DOS piezas coinciden: si alguien «arregla» una, esta prueba lo caza.
  assert.equal(hostDeEvidencia('sántander.cl').host, null);
  assert.equal(hostDeEvidencia('SÁNTANDER.CL').host, null);
  assert.equal(dominioValido('sántander.cl'), null);
  assert.equal(hostDeEvidencia('xn--sntander-9za.cl').host, 'xn--sntander-9za.cl', 'en punycode sí');
});

test('el `www.` se conserva, a diferencia del medidor, y es deliberado', () => {
  // `www.vcardqrcodegenerator.com` es lo que su tarjeta declara. Recortar la etiqueta convertiría
  // una evidencia literal en una deducción nuestra, y puede haber tarjeta en uno y no en el otro.
  assert.equal(hostDeEvidencia('www.vcardqrcodegenerator.com').host, 'www.vcardqrcodegenerator.com');
  assert.equal(dominioValido('www.vcardqrcodegenerator.com'), 'vcardqrcodegenerator.com', 'el medidor sí lo recorta, y para medir una empresa está bien');
});

test('las tres formas REALES de endpoint dan host, y la tercera no es el host de la tarjeta', () => {
  // url de primer nivel (0.3.0, Atlassian Rovo)
  assert.deepEqual(hostsDeTarjeta(tarjeta('a2a.atlassian.com.agent.json')), ['a2a.atlassian.com']);
  // supportedInterfaces (1.0)
  assert.deepEqual(hostsDeTarjeta(tarjeta('agents.ml.agent-card.json')), ['agents.ml']);
  // y una tarjeta servida en un host que declara OTRO: por eso el candidato es el declarado, no el
  // del archivo. Clavar «el host del sitio» perdería este endpoint.
  assert.deepEqual(hostsDeTarjeta(tarjeta('www.specification.website.agent-card.json')), ['mcp.specification.website']);
  // Una tarjeta sin endpoint no deja candidato, y eso es correcto: no se inventa una cuarta forma.
  assert.deepEqual(hostsDeTarjeta({ name: 'x', skills: [] }), []);
  assert.deepEqual(hostsDeTarjeta(null), []);
});

test('una pasada que no pudo preguntar NO se reporta como vacía', async () => {
  // Un cero silencioso aquí se lee como «no hay nadie publicando tarjetas»: una afirmación falsa
  // sobre el mundo, que después se repite. El instrumento falla hacia el ruido.
  const r = await buscar({ paginas: 1, ghImpl: async () => { throw new Error('sin credencial'); }, fetchImpl: async () => { throw new Error('no'); } });
  assert.equal(r.candidatos.size, 0);
  assert.ok(r.fallas > 0, 'la falla se cuenta y se dice');
});

test('una tarjeta que no baja cuenta como falla, no como dominio sin endpoint', async () => {
  const items = [{ repository: { full_name: 'a/b' }, path: '.well-known/agent-card.json', html_url: 'https://github.com/a/b/blob/x' }];
  const gh = async () => JSON.stringify({ total_count: 1, items });
  const r = await buscar({ paginas: 1, ghImpl: gh, fetchImpl: async () => ({ ok: false, status: 404, text: async () => '' }) });
  assert.equal(r.archivos, 1);
  assert.equal(r.fallas, 1);
  assert.equal(r.sinEndpoint, 0, 'no sabemos si declara endpoint: no se afirma que no');
  assert.equal(r.candidatos.size, 0);
});

test('la pasada buena deja el candidato con su evidencia citada', async () => {
  const items = [{ repository: { full_name: 'moxno/ztds.ai' }, path: '.well-known/agent-card.json', html_url: 'https://github.com/moxno/ztds.ai/blob/x/.well-known/agent-card.json' }];
  const gh = async () => JSON.stringify({ total_count: 1, items });
  const fetchImpl = async () => ({ ok: true, text: async () => JSON.stringify({ url: 'https://ztds.ai/a2a' }) });
  const r = await buscar({ paginas: 1, ghImpl: gh, fetchImpl });
  assert.deepEqual([...r.candidatos.keys()], ['ztds.ai']);
  assert.deepEqual(r.candidatos.get('ztds.ai').fuentes, ['tarjeta-en-repo']);
  assert.match(r.candidatos.get('ztds.ai').evidencias[0], /github\.com\/moxno/, 'un candidato sin de dónde salió no se puede auditar');
});

test('el padrón ACUMULA: una pasada nueva no borra la evidencia ni el veredicto de la anterior', () => {
  const padron = { dominios: { 'ztds.ai': { fuentes: ['tarjeta-en-repo'], evidencias: ['https://github.com/moxno/ztds.ai'], visto: '2026-12-02T00:00:00.000Z', estado: 'sin-tarjeta', razon: 'http_404' } } };
  const nuevos = fundir(padron, new Map([['ztds.ai', { fuentes: ['otra'], evidencias: [] }], ['agents.ml', { fuentes: ['tarjeta-en-repo'], evidencias: ['x'] }]]), '2026-12-03T00:00:00.000Z');
  assert.equal(nuevos, 1, 'sólo el que no estaba');
  assert.equal(padron.dominios['ztds.ai'].estado, 'sin-tarjeta', 'un dominio ya medido NO vuelve a pendiente: gastaría otra petición a un tercero por lo mismo');
  assert.equal(padron.dominios['ztds.ai'].razon, 'http_404');
  assert.deepEqual(padron.dominios['ztds.ai'].evidencias, ['https://github.com/moxno/ztds.ai'], 'la evidencia vieja sigue ahí');
  assert.deepEqual(padron.dominios['ztds.ai'].fuentes, ['tarjeta-en-repo', 'otra']);
  assert.equal(padron.dominios['agents.ml'].estado, 'pendiente');
});

test('D se lee de la ruta que se DECLARA descubierta, y si no, no se lee', async () => {
  // El censo ya tuvo el defecto espejo: un filtro que no podía casar daba cero. Leer `total` de una
  // ruta que dejó de ser la de descubiertas sería sumar otra cosa a D.
  assert.equal(await leerD('https://x', { fetchImpl: async () => ({ ok: true, json: async () => ({ class: 'descubierto', total: 7 }) }) }), 7);
  assert.equal(await leerD('https://x', { fetchImpl: async () => ({ ok: true, json: async () => ({ class: 'agents', total: 7 }) }) }), null, 'otra clase: no es D');
  assert.equal(await leerD('https://x', { fetchImpl: async () => ({ ok: false, status: 404 }) }), null);
  assert.equal(await leerD('https://x', { fetchImpl: async () => { throw new Error('red'); } }), null);
});

test('la espera por dominio deja el candidato PENDIENTE, no descartado', async () => {
  // Es la trampa de este lote: la casa sólo mira un dominio una vez por hora, y leer eso como
  // «no tiene tarjeta» mataría un candidato bueno por una razón que no habla de él.
  const casa = 'https://x', token = 't';
  const con = (j, ok = true, status = 200) => async () => ({ ok, status, json: async () => j });
  assert.equal((await sembrar('a.com', { casa, token, fetchImpl: con({ skipped: [{ reason: 'espera_por_dominio' }], found: [] }) })).estado, 'pendiente');
  assert.equal((await sembrar('a.com', { casa, token, fetchImpl: con({ skipped: [{ reason: 'http_404' }], found: [] }) })).estado, 'sin-tarjeta');
  assert.equal((await sembrar('a.com', { casa, token, fetchImpl: con({ nyx5_house: true, found: [] }) })).estado, 'casa-nyx5');
  assert.equal((await sembrar('a.com', { casa, token, fetchImpl: con({ reason: 'nope' }, false, 401) })).estado, 'error');
  const r = await sembrar('a.com', { casa, token, fetchImpl: con({ found: [{ rail: 'a2a', name: 'X' }] }) });
  assert.deepEqual([r.estado, r.riel, r.nombre], ['alcanzado', 'a2a', 'X']);
});

test('PLANTILLA no se come un dominio real con guión ni con número', () => {
  // Precisión sobre cobertura: un falso positivo aquí retiene un candidato bueno para siempre.
  for (const d of ['industrial-hire.ai', 'api.safety-quotient.dev', 'nhanaz.io.vn', 'cis2042.github.io', 'ai-village-agents.github.io']) {
    assert.equal(PLANTILLA.test(d), false, `${d} es real y no debe parecer plantilla`);
    assert.equal(hostDeEvidencia(d).host, d);
  }
});

test('el nombre de un repo de Pages ES el host; el de un repo de proyecto NO', () => {
  // `i10s/i10s.github.io` se sirve en `i10s.github.io`: no hay deducción. Un repo de proyecto se
  // sirve bajo una SUBRUTA, así que su `.well-known` no es el del host y ofrecerlo mandaría al
  // descubridor a pedirle la tarjeta a un dueño que no es ése.
  assert.equal(hostDePages('i10s/i10s.github.io'), 'i10s.github.io');
  assert.equal(hostDePages('HarperZ9/HarperZ9.github.io'), 'harperz9.github.io', 'en minúsculas, que es el host');
  assert.equal(hostDePages('cis2042/ux3-product-design-harness'), null);
  assert.equal(hostDePages('a/b.github.io.evil'), null, 'contener el nombre no es serlo: el patrón va anclado');
  assert.equal(hostDePages(''), null);
  assert.equal(hostDePages(null), null);
});

test('el `homepage` del repo se pregunta UNA vez por repositorio, no una por archivo', async () => {
  // Dos tarjetas en el mismo repo son el caso real (`safety-quotient-lab/psychology-agent` tiene
  // dos). Preguntar por archivo gastaría el doble de cuota para la misma respuesta.
  const items = [
    { repository: { full_name: 'o/r' }, path: '.well-known/agent-card.json', html_url: 'https://github.com/o/r/blob/x/a' },
    { repository: { full_name: 'o/r' }, path: '.well-known/otra.agent-card.json', html_url: 'https://github.com/o/r/blob/x/b' },
  ];
  let metadatos = 0;
  const ghImpl = async (_c, args) => {
    if (args[0] === 'api' && String(args[1]).startsWith('repos/')) { metadatos++; return JSON.stringify({ homepage: 'https://openagreements.org' }); }
    return JSON.stringify({ total_count: 2, items });
  };
  const fetchImpl = async () => ({ ok: true, text: async () => JSON.stringify({ name: 'x' }) });
  const r = await buscar({ paginas: 1, ghImpl, fetchImpl });
  assert.equal(metadatos, 1, 'una consulta de metadatos por repo');
  assert.deepEqual([...r.candidatos.keys()], ['openagreements.org']);
  assert.deepEqual(r.candidatos.get('openagreements.org').fuentes, ['homepage-del-repo']);
  assert.equal(r.sinEndpoint, 2, 'las dos tarjetas no declaran endpoint, y eso se dice');
});

test('el veredicto se guarda DESPUÉS DE CADA DOMINIO: un lote interrumpido no pierde lo medido', async () => {
  // Defecto real, medido el 2-dic: el lote de 130 se cortó cuando murió la sesión y el padrón —que
  // se escribía al final— perdió ~105 veredictos, mientras la casa SÍ se quedaba con las tarjetas
  // (D subió de 18 a 32). Reanudar volvía a pedirle a terceros por dominios ya medidos.
  const padron = { dominios: { 'a.test': { estado: 'pendiente' }, 'b.test': { estado: 'pendiente' }, 'c.test': { estado: 'pendiente' } } };
  const fotos = [];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ found: [{ rail: 'a2a', name: 'X' }] }) });
  await correrLote(['a.test', 'b.test', 'c.test'], {
    casa: 'https://casa.test', token: 't', padron, pausaMs: 0, fetchImpl,
    guardar: (p) => { fotos.push(JSON.parse(JSON.stringify(p.dominios))); },
  });
  assert.equal(fotos.length, 3, 'una escritura por dominio, no una al final');
  assert.equal(fotos[0]['a.test'].estado, 'alcanzado', 'lo medido ya está escrito antes de seguir');
  assert.equal(fotos[0]['b.test'].estado, 'pendiente', 'y lo que no se midió sigue pendiente');
});

test('si el lote revienta a mitad, lo ya escrito sobrevive', async () => {
  const padron = { dominios: { 'a.test': { estado: 'pendiente' }, 'b.test': { estado: 'pendiente' } } };
  const disco = {};
  const fetchImpl = async () => ({ ok: true, json: async () => ({ skipped: [{ reason: 'no_card' }] }) });
  const guardar = (p) => {
    if (Object.values(p.dominios).filter((e) => e.estado !== 'pendiente').length === 2) throw new Error('se cortó la sesión');
    Object.assign(disco, JSON.parse(JSON.stringify(p.dominios)));
  };
  await assert.rejects(() => correrLote(['a.test', 'b.test'], { casa: 'https://casa.test', token: 't', padron, pausaMs: 0, fetchImpl, guardar }));
  assert.equal(disco['a.test'].estado, 'sin-tarjeta', 'el primero quedó en el disco aunque el segundo matara la corrida');
});

test('el CLI de sembrar le pasa el escritor al lote (el que corre es el CLI, no el módulo)', () => {
  // La lección de `escuchar`: un guardia que mire sólo el módulo da verde con el defecto vivo del
  // otro lado. Lo que de verdad siembra en producción es este bloque.
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sembrar-descubrimiento.mjs'), 'utf8');
  const cli = src.slice(src.indexOf('fileURLToPath(import.meta.url) === path.resolve'));
  assert.match(cli, /correrLote\(/, 'el CLI corre el lote reanudable');
  assert.match(cli, /guardar:\s*seco\s*\?\s*null\s*:\s*escribirPadron/, 'y le pasa el escritor, salvo en --seco');
  assert.doesNotMatch(cli, /writeFileSync/, 'el CLI ya no escribe el padrón una sola vez al final');
});

test('cada consulta está ANCLADA a un archivo o a un campo propio de A2A', () => {
  // El techo de GitHub es por consulta, así que ampliar el padrón se hace variando la consulta. La
  // tentación es aflojar el ancla: `"protocolVersion" "skills"` devuelve 19.104 archivos, pero son
  // JSON de cualquier cosa, y de ahí saldrían hosts que nadie publicó como agente — adivinar con
  // más pasos, que es exactamente lo que la regla de cortesía prohíbe.
  assert.ok(CONSULTAS.length >= 2, 'las dos rutas que el descubridor conoce, como mínimo');
  for (const q of CONSULTAS) assert.ok(ANCLADA.test(q), `consulta sin ancla: ${q}`);
  // Y el ancla tiene que RECHAZAR de verdad lo que no lo está: un ancla que acepta todo no es ancla.
  for (const suelta of ['"protocolVersion" "skills" language:JSON', 'a2a agent language:JSON', '"skills"']) {
    assert.equal(ANCLADA.test(suelta), false, `el ancla dejó pasar una consulta suelta: ${suelta}`);
  }
  // Las dos rutas canónicas siguen estando: una consulta nueva AGREGA, no reemplaza.
  assert.ok(CONSULTAS.includes('filename:agent-card.json path:.well-known'));
  assert.ok(CONSULTAS.includes('filename:agent.json path:.well-known'));
});
