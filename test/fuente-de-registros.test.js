// La fuente de registros entrega CANDIDATOS, y lo que se prueba acá es lo que puede salir mal sin
// que nadie lo note: que un host sucio pase la higiene, que el cursor avance sobre un lote vacío
// (saltándose entradas que nunca se leyeron), y que un host de este registro llegue al padrón sin
// decir de dónde vino — porque de esta fuente un `sin-tarjeta` es lo NORMAL, no un fallo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTROS, hostDeUrl, recorrer, UA } from '../scripts/fuente-de-registros.mjs';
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
