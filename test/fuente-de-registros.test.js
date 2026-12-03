// La fuente de registros entrega CANDIDATOS, y lo que se prueba acá es lo que puede salir mal sin
// que nadie lo note: que un host sucio pase la higiene, que el cursor avance sobre un lote vacío
// (saltándose entradas que nunca se leyeron), y que un host de este registro llegue al padrón sin
// decir de dónde vino — porque de esta fuente un `sin-tarjeta` es lo NORMAL, no un fallo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTROS, hostDeUrl, recorrer, UA } from '../scripts/fuente-de-registros.mjs';
import { paresDe, anotar, lineaDeResumen, leerD, RESULTADOS } from '../scripts/sembrar-mcp.mjs';
import { esMcp, endpointMcpDe, candidatosDe, leerDescubiertas } from '../scripts/puente-a2a-mcp.mjs';
import { fundir } from '../scripts/fuente-de-dominios.mjs';

const mcp = REGISTROS.find((r) => r.id === 'mcp-oficial');

/** Un registro de juguete: páginas en memoria, y anota con qué cursor se le preguntó cada vez. */
const registroFalso = (paginas) => {
  const pedidos = [];
  const impl = async (url) => {
    const u = new URL(url);
    pedidos.push(u.searchParams.get('cursor'));
    const i = pedidos.length - 1;
    const pg = paginas[i];
    if (!pg) return { ok: true, json: async () => ({ servers: [], metadata: {} }) };
    return { ok: true, json: async () => pg };
  };
  return { impl, pedidos };
};

test('la higiene de dominios es la MISMA que la de la fuente de GitHub', () => {
  assert.equal(hostDeUrl('https://api.ejemplo-real.ai/mcp'), 'api.ejemplo-real.ai');
  assert.equal(hostDeUrl('https://nyx5.com/mcp'), null, 'lo nuestro no es un descubierto');
  assert.equal(hostDeUrl('https://algo.ngrok-free.app/mcp'), null, 'túnel efímero');
  assert.equal(hostDeUrl('https://localhost:3000/mcp'), null);
  assert.equal(hostDeUrl('https://{host}/mcp'), null, 'plantilla');
  assert.equal(hostDeUrl('no-es-una-url'), null);
  assert.equal(hostDeUrl(''), null);
});

test('de una entrada salen los hosts de `remotes` Y el del sitio del dueño', () => {
  const urls = mcp.urls({ server: {
    remotes: [{ type: 'streamable-http', url: 'https://api.uno.ai/mcp' }, { url: 'https://dos.ai/x' }],
    websiteUrl: 'https://sitio.uno.ai/docs',
  } });
  assert.deepEqual(urls, ['https://api.uno.ai/mcp', 'https://dos.ai/x', 'https://sitio.uno.ai/docs']);
});

test('una entrada sin ninguna url no deja candidato y se cuenta', async () => {
  const { impl } = registroFalso([{ servers: [{ server: { name: 'x' } }], metadata: {} }]);
  const r = await recorrer(mcp, { paginas: 1, fetchImpl: impl });
  assert.equal(r.candidatos.size, 0);
  assert.equal(r.sinUrl, 1);
});

test('EL CURSOR SE GUARDA: la pasada siguiente arranca donde quedó', async () => {
  const { impl, pedidos } = registroFalso([
    { servers: [{ server: { remotes: [{ url: 'https://a.ai/m' }] } }], metadata: { nextCursor: 'c1' } },
    { servers: [{ server: { remotes: [{ url: 'https://b.ai/m' }] } }], metadata: { nextCursor: 'c2' } },
  ]);
  const r = await recorrer(mcp, { paginas: 2, fetchImpl: impl });
  assert.deepEqual(pedidos, [null, 'c1'], 'la segunda página se pide con el cursor de la primera');
  assert.equal(r.cursor, 'c2', 'y el cursor para la pasada siguiente queda guardado');

  const seg = registroFalso([{ servers: [{ server: { remotes: [{ url: 'https://c.ai/m' }] } }], metadata: {} }]);
  await recorrer(mcp, { paginas: 1, cursor: r.cursor, fetchImpl: seg.impl });
  assert.deepEqual(seg.pedidos, ['c2'], 'y se USA, no se vuelve a empezar de cero');
});

test('un lote VACÍO no avanza el cursor: saltarse entradas no leídas es lo que no se perdona', async () => {
  const { impl } = registroFalso([
    { servers: [{ server: { remotes: [{ url: 'https://a.ai/m' }] } }], metadata: { nextCursor: 'c1' } },
    { servers: [], metadata: { nextCursor: 'c9' } },   // vacío pero con cursor nuevo
  ]);
  const r = await recorrer(mcp, { paginas: 5, fetchImpl: impl });
  assert.equal(r.cursor, 'c1', 'se queda en el último cursor que SÍ trajo entradas, no en c9');
  assert.equal(r.paginas, 2);
});

test('el tope de páginas se respeta aunque el registro siga ofreciendo cursor', async () => {
  const pagina = { servers: [{ server: { remotes: [{ url: 'https://a.ai/m' }] } }], metadata: { nextCursor: 'siempre-hay-mas' } };
  const { impl, pedidos } = registroFalso([pagina, pagina, pagina, pagina, pagina]);
  const r = await recorrer(mcp, { paginas: 3, fetchImpl: impl });
  assert.equal(r.paginas, 3);
  assert.equal(pedidos.length, 3);
});

test('un HTTP que no es 200 corta la pasada y se cuenta como falla, sin tirar la pasada', async () => {
  const impl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const r = await recorrer(mcp, { paginas: 3, fetchImpl: impl });
  assert.equal(r.fallas, 1);
  assert.equal(r.paginas, 0);
  assert.equal(r.candidatos.size, 0);
});

test('el candidato dice de qué REGISTRO vino, porque acá `sin-tarjeta` es lo normal', async () => {
  const { impl } = registroFalso([{ servers: [{ server: { remotes: [{ url: 'https://a.ai/m' }] } }], metadata: {} }]);
  const r = await recorrer(mcp, { paginas: 1, fetchImpl: impl });
  assert.deepEqual(r.candidatos.get('a.ai').fuentes, ['registro-mcp-oficial']);
  const padron = { dominios: {} };
  fundir(padron, r.candidatos);
  assert.deepEqual(padron.dominios['a.ai'].fuentes, ['registro-mcp-oficial'],
    'y la marca sobrevive al padrón: sin ella, nueve de cada diez sin-tarjeta parecen un sembrador roto');
});

test('la pasada se identifica: un registro público merece saber quién pregunta', async () => {
  let cabeceras = null;
  const impl = async (_u, o) => { cabeceras = o?.headers || {}; return { ok: true, json: async () => ({ servers: [], metadata: {} }) }; };
  await recorrer(mcp, { paginas: 1, fetchImpl: impl });
  assert.equal(cabeceras['user-agent'], UA);
  assert.match(UA, /nyx5\.com/);
});

// ---------- EL SEMBRADOR DEL RIEL MCP (NX-RED-8, 3-dic-2026) ----------
// El sembrador del riel A2A recibe DOMINIOS; este necesita el ENDPOINT que el dueño declaró,
// porque el riel MCP no adivina rutas. Lo que se ata acá es la lectura del registro y el contador,
// que es todo lo que este script hace: la red la toca la casa.
const PAGINA = {
  servers: [
    { server: { name: 'uno', websiteUrl: 'https://uno.com', remotes: [{ url: 'https://uno.com/mcp', type: 'streamable-http' }] } },
    // El MISMO par dos veces en el lote es un par, no dos.
    { server: { name: 'uno-otra-vez', remotes: [{ url: 'https://uno.com/mcp', type: 'streamable-http' }] } },
    // Dos endpoints del mismo host son DOS pares: un dueño puede servir dos servidores.
    { server: { name: 'dos', remotes: [{ url: 'https://dos.com/a' }, { url: 'https://dos.com/b' }] } },
    // Hacia adentro y sin esquema: no son hosts públicos y se caen antes de salir.
    { server: { name: 'malo', remotes: [{ url: 'https://localhost/mcp' }, { url: 'no-es-una-url' }] } },
    // Un endpoint de OTRO host que el del registro NO se filtra acá: el riel lo rechaza y así se
    // puede contar cuántos vienen así. Filtrarlo en silencio esconde el dato.
    { server: { name: 'ajeno', websiteUrl: 'https://tres.com', remotes: [{ url: 'https://cuatro.com/mcp' }] } },
    // Una entrada sin `remotes` no da par: no hay endpoint que su dueño haya declarado.
    { server: { name: 'local', websiteUrl: 'https://cinco.com' } },
  ],
};

test('los pares salen del `remotes[]` del dueño, sin repetir y sin hosts privados', () => {
  const pares = paresDe(PAGINA.servers);
  assert.deepEqual(pares.map((p) => `${p.domain}|${p.endpoint}`), [
    'uno.com|https://uno.com/mcp',
    'dos.com|https://dos.com/a',
    'dos.com|https://dos.com/b',
    'cuatro.com|https://cuatro.com/mcp',
  ]);
  assert.equal(pares[0].type, 'streamable-http', 'el tipo que declaró su dueño se conserva');
  assert.equal(pares[1].type, null, 'y si no lo declaró, es null y no un invento');
});

test('`anotar` no llama alcanzado a una respuesta sin hallazgo', () => {
  assert.equal(anotar({ found: [{ tools: [1, 2] }] }, 200).estado, 'alcanzado');
  assert.equal(anotar({ found: [{ tools: [1, 2] }] }, 200).herramientas, 2);
  // Un 401 ya NO es `sin-servidor`: ahí hay un servidor y pide cuenta. Ver `test/sembrador-mcp.test.js`.
  assert.equal(anotar({ found: [], skipped: [{ reason: 'necesita_credencial:http_401' }] }, 200).estado, 'con-credencial');
  assert.equal(anotar({ found: [], skipped: [{ reason: 'necesita_credencial:http_401' }] }, 200).razon, 'necesita_credencial:http_401');
  assert.equal(anotar({ found: [], skipped: [{ reason: 'robots_prohibe' }] }, 200).estado, 'sin-servidor');
  assert.equal(anotar(null, 401).estado, 'no-salio');
  assert.equal(anotar({ found: [] }, 200).razon, 'sin_razon', 'una respuesta sin razón se nombra, no se omite');
});

test('la línea del resumen se arma DESDE las claves: nadie escribe una a mano', () => {
  // El defecto del 3-dic en el sembrador del otro riel: la plantilla decía `conmutados` y el
  // contador vivía en `conmutado`, así que imprimió un CERO con nueve conmutados en el log.
  const linea = lineaDeResumen({ alcanzado: 3, 'sin-servidor': 7 });
  for (const k of RESULTADOS) assert.match(linea, new RegExp(`${k}=`), `${k} no sale en la línea`);
  assert.match(linea, /alcanzado=3/);
  assert.match(linea, /sin-servidor=7/);
  assert.match(linea, /no-salio=0/, 'un resultado en cero se imprime, no se omite');
});

test('D(mcp) se lee de la ruta que SE DECLARA descubierta, y del riel pedido', async () => {
  const pedidas = [];
  const fetchImpl = async (u) => { pedidas.push(String(u)); return new Response(JSON.stringify({ class: 'descubierto', total: 12, discovered: [] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  assert.equal(await leerD('https://casa.test', { fetchImpl }), 12);
  assert.match(pedidas[0], /rail=mcp/, 'si no filtra por riel, estaría leyendo la cifra del otro');
  const miente = async () => new Response(JSON.stringify({ class: 'agents', total: 999 }), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => leerD('https://casa.test', { fetchImpl: miente }), /no se declara descubierta/);
});

// ---------- EL PUENTE DE LOS QUE YA TENÍAMOS (NX-RED-8) ----------
// LAS FORMAS SON REALES Y SE MIDIERON EN PRODUCCIÓN EL 3-DIC-2026, no se inventaron: de 150
// dominios a los que la casa les habló por el riel A2A, 26 contestaron que su riel no es ése, y
// entre las razones aparecieron estas cuatro escrituras del MISMO transporte. Si el puente clavara
// `binding === 'MCP'`, las otras tres quedan sin puente y son la mayoría.
const BINDINGS_REALES = ['MCP', 'MCP-streamable-http', 'MCP-STREAMABLE-HTTP', 'streamable-http', 'https://modelcontextprotocol.io/specific', 'mcp'];

test('las cuatro escrituras reales de «MCP» se reconocen, y «JSONRPC» no', () => {
  for (const b of BINDINGS_REALES) assert.equal(esMcp(b), true, `${b} es MCP y no se reconoció`);
  for (const b of ['JSONRPC', 'HTTP+JSON', 'GRPC', '', null, undefined, 'HTTP+JSON+X402']) assert.equal(esMcp(b), false, `${b} NO es MCP`);
});

test('el puente toma el endpoint cuyo binding dice MCP, no el primero de la tarjeta', () => {
  // La forma real de `agentgates.ai`: ofrece JSONRPC primero y MCP después. El primero es justo el
  // que ya falló, así que tomar `endpoints[0]` sería reintentar el riel que no sirve.
  const e = { domain: 'agentgates.ai', endpoints: [
    { url: 'https://agentgates.ai/a2a', binding: 'JSONRPC' },
    { url: 'https://agentgates.ai/mcp', binding: 'MCP' },
    { url: 'https://agentgates.ai/http', binding: 'HTTP+JSON' },
  ] };
  assert.equal(endpointMcpDe(e), 'https://agentgates.ai/mcp');
  assert.equal(endpointMcpDe({ domain: 'x.com', endpoints: [{ url: 'https://x.com/a2a', binding: 'JSONRPC' }] }), null);
  assert.equal(endpointMcpDe({}), null);
  // Y también cuando lo que nombra MCP es la VERSIÓN del protocolo y no el binding, que es la forma
  // de las tarjetas que traen `https://modelcontextprotocol.io/specific…` ahí.
  assert.equal(endpointMcpDe({ domain: 'y.com', endpoints: [{ url: 'https://y.com/mcp', binding: null, protocol_version: 'https://modelcontextprotocol.io/specific' }] }), 'https://y.com/mcp');
});

test('el candidato de OTRO host sale marcado, no filtrado: un total que esconde 13 miente', () => {
  const cand = candidatosDe([
    { domain: 'aadhar.sh', endpoints: [{ url: 'https://aadhar.sh/mcp', binding: 'MCP' }] },
    // La forma real de `childadhd.ai`: su tarjeta declara el endpoint en el host de otro.
    { domain: 'childadhd.ai', endpoints: [{ url: 'https://www.emorahealth.com/mcp', binding: 'mcp' }] },
    { domain: 'sin-mcp.com', endpoints: [{ url: 'https://sin-mcp.com/a2a', binding: 'JSONRPC' }] },
  ]);
  assert.equal(cand.length, 2, 'los que declaran MCP son dos, y el de otro host es uno de ellos');
  assert.deepEqual(cand.map((c) => c.mismoHost), [true, false]);
  assert.equal(cand[1].host, 'www.emorahealth.com', 'se dice a qué host apunta, para poder decidirlo después');
});

test('el puente lee la ruta que SE DECLARA descubierta, y pagina hasta el final', async () => {
  const paginas = [
    { class: 'descubierto', total: 3, discovered: [{ domain: 'a.com' }, { domain: 'b.com' }], next: 'b.com' },
    { class: 'descubierto', total: 3, discovered: [{ domain: 'c.com' }], next: null },
  ];
  let i = 0;
  const fetchImpl = async () => new Response(JSON.stringify(paginas[i++]), { status: 200, headers: { 'content-type': 'application/json' } });
  const todas = await leerDescubiertas('https://casa.test', { fetchImpl });
  assert.deepEqual(todas.map((e) => e.domain), ['a.com', 'b.com', 'c.com'], 'una sola página habría dejado a c.com fuera en silencio');
  const miente = async () => new Response(JSON.stringify({ class: 'agents', discovered: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => leerDescubiertas('https://casa.test', { fetchImpl: miente }), /no se declara descubierta/);
});
