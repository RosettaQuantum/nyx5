// node --test test/
// El sembrador del riel MCP: la clasificación de una respuesta de la casa y el mapa de reanudación.
//
// POR QUÉ EXISTE: la primera pasada de 400 pares imprimió `alcanzado=116 · sin-servidor=281`, y
// 42 de esos 281 traían la razón `espera_por_dominio` — la espera de una hora POR DOMINIO que la
// casa aplica, que es NUESTRO freno. A esos endpoints nunca se les preguntó nada. Contarlos como
// «sin servidor» miente dos veces: le resta rendimiento al riel y los deja muertos para siempre
// en el mapa de reanudación, porque el mapa no reintenta lo que ya tiene anotado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { anotar, lineaDeResumen, RESULTADOS, APLAZADAS, CON_CREDENCIAL, leerEstado, escribirEstado, medidos } from '../scripts/sembrar-mcp.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-siembra-')), 'e.json');
const salto = (razon) => ({ skipped: [{ reason: razon }] });

test('la espera por dominio es `aplazado`, no `sin-servidor`', () => {
  assert.equal(anotar(salto('espera_por_dominio'), 200).estado, 'aplazado');
  assert.equal(anotar(salto('espera_por_dominio'), 200).razon, 'espera_por_dominio', 'la razón se conserva');
  // Y lo que SÍ es un veredicto sobre el otro lado sigue siendo sin-servidor.
  for (const r of ['robots_prohibe', 'sin_herramientas', 'robots_530']) {
    assert.equal(anotar(salto(r), 200).estado, 'sin-servidor', r);
  }
  assert.equal(anotar({ found: [{ tools: ['a', 'b'] }] }, 200).estado, 'alcanzado');
  assert.equal(anotar(null, 502).estado, 'no-salio');
});

test('la línea del resumen declara `aplazado` aparte y sale de RESULTADOS', () => {
  assert.ok(RESULTADOS.includes('aplazado'));
  const l = lineaDeResumen({ alcanzado: 116, aplazado: 42, 'sin-servidor': 239 });
  assert.match(l, /aplazado=42/);
  assert.match(l, /sin-servidor=239/);
  assert.match(l, /con-credencial=0/, 'un resultado que no ocurrió se imprime en cero, no se omite');
  // El cero de un resultado que no ocurrió se imprime igual: un contador ausente se lee como
  // «no pasó» cuando en realidad era «no lo conté».
  assert.match(l, /no-salio=0/);
  for (const k of RESULTADOS) assert.match(l, new RegExp(`${k}=`), `${k} figura en la línea`);
});

test('un aplazado no entra al mapa de reanudación, y el que ya entró con la etiqueta vieja sale', () => {
  const ruta = tmp();
  escribirEstado({
    cursor: 'c1',
    hechos: {
      'a.com|https://a.com/mcp': { estado: 'alcanzado', herramientas: 3 },
      'b.com|https://b.com/mcp': { estado: 'sin-servidor', razon: 'necesita_credencial:http_401' },
      // los 42 de la primera pasada: etiqueta vieja, razón nuestra
      'c.com|https://c.com/mcp': { estado: 'sin-servidor', razon: 'espera_por_dominio' },
      'd.com|https://d.com/mcp': { estado: 'aplazado', razon: 'espera_por_dominio' },
    },
  }, ruta);
  const e = leerEstado(ruta);
  assert.deepEqual(Object.keys(e.hechos).sort(), ['a.com|https://a.com/mcp', 'b.com|https://b.com/mcp'],
    'el alcanzado y la negativa real quedan; los dos aplazados vuelven a la cola');
  assert.equal(e.cursor, 'c1', 'el cursor del registro no se pierde al limpiar');
  assert.ok(APLAZADAS.includes('espera_por_dominio'));
});

test('un estado que no existe o está roto arranca vacío en vez de reventar', () => {
  const r = tmp();
  assert.deepEqual(leerEstado(r), { cursor: null, hechos: {} });
  fs.writeFileSync(r, '{no es json');
  assert.deepEqual(leerEstado(r), { cursor: null, hechos: {} });
});

// Un 401 PRUEBA que hay un servidor ahí: lo único que dice es que pide cuenta. Medido el 3-dic
// sobre 738 pares, son 298 — el 40,4% de todo lo probado, o sea la población más grande, metida
// bajo una etiqueta que afirma «ahí no hay nada».
test('un 401 o 403 es `con-credencial`, no `sin-servidor`: ahí HAY un servidor', () => {
  for (const r of ['necesita_credencial:http_401', 'necesita_credencial:http_403']) {
    const n = anotar(salto(r), 200);
    assert.equal(n.estado, 'con-credencial', r);
    assert.equal(n.razon, r, 'la razón se conserva con su código');
  }
  // Y lo que de verdad es ausencia o negativa del sitio sigue siendo sin-servidor.
  for (const r of ['robots_prohibe', 'sin_herramientas', 'robots_530', 'json_invalido', 'sin_razon']) {
    assert.equal(anotar(salto(r), 200).estado, 'sin-servidor', r);
  }
  assert.ok(RESULTADOS.includes('con-credencial'));
  assert.match(lineaDeResumen({ alcanzado: 200, 'con-credencial': 298 }), /con-credencial=298/);
});

// Las dos razones de la lista son las que de verdad emite el riel, no las que yo recuerdo: si
// `riel-mcp.js` deja de emitirlas, esta prueba lo dice antes de que el conteo se vuelva cero.
test('las dos razones de `con-credencial` son las que el riel emite de verdad', async () => {
  const fuente = await fs.promises.readFile(new URL('../src/correo/riel-mcp.js', import.meta.url), 'utf8');
  for (const r of CON_CREDENCIAL) {
    const codigo = r.split('http_')[1];
    assert.match(fuente, new RegExp(`necesita_credencial:http_\\$\\{r\\.status\\}|necesita_credencial:http_${codigo}`),
      `el riel no emite ${r}: la lista del sembrador quedó hablando sola`);
  }
  assert.match(fuente, /r\.status === 401 \|\| r\.status === 403/, 'y son esos dos códigos y no otros');
});

// Al contrario del aplazado, SE QUEDA anotado: reintentar no consigue la credencial, y volver a
// golpear a diario el servidor de alguien que ya dijo 401 no es cortesía.
test('un `con-credencial` no vuelve a la cola, y un `aplazado` sí', () => {
  const ruta = tmp();
  escribirEstado({ cursor: 'c', hechos: {
    'a.com|https://a.com/mcp': { estado: 'con-credencial', razon: 'necesita_credencial:http_401' },
    'b.com|https://b.com/mcp': { estado: 'aplazado', razon: 'espera_por_dominio' },
  } }, ruta);
  assert.deepEqual(Object.keys(leerEstado(ruta).hechos), ['a.com|https://a.com/mcp']);
});

// La lista es EXACTA, y no es cosmética: el `code` de un error JSON-RPC ajeno entra en la razón
// (`initialize_error:${code}`), y la spec dice que es un número pero un servidor hostil manda lo
// que quiera. Con un patrón flojo, ese servidor se cuenta a sí mismo dentro del «mercado que pide
// cuenta» — un número de estrategia escrito por el medido.
test('la lista de `con-credencial` es exacta: un error ajeno no se cuela en esa población', () => {
  for (const r of [
    'initialize_error:necesita_credencial',      // el `code` que escribió el otro lado
    'tools_error:necesita_credencial:http_401',
    'robots_prohibe necesita cuenta',
    'xnecesita_credencial:http_401',
  ]) {
    assert.equal(anotar(salto(r), 200).estado, 'sin-servidor', `${r} NO es con-credencial`);
  }
  assert.equal(anotar(salto('necesita_credencial:http_401'), 200).estado, 'con-credencial', 'el de la casa sí');
});

// Los 298 que la primera pasada guardó como `sin-servidor` con razón de credencial se re-rotulan
// al leer. No cambia a quién se le pregunta: cambia que el archivo deje de afirmar «ahí no hay
// nada» de un servidor que contestó 401.
test('el mapa viejo se re-rotula: razón de credencial deja de decir `sin-servidor`', () => {
  const ruta = tmp();
  escribirEstado({ cursor: 'c', hechos: {
    'a.com|https://a.com/mcp': { estado: 'sin-servidor', razon: 'necesita_credencial:http_401', cuando: 'x' },
    'b.com|https://b.com/mcp': { estado: 'sin-servidor', razon: 'robots_prohibe' },
    'c.com|https://c.com/mcp': { estado: 'alcanzado', herramientas: 3 },
  } }, ruta);
  const h = leerEstado(ruta).hechos;
  assert.equal(h['a.com|https://a.com/mcp'].estado, 'con-credencial', 're-rotulado');
  assert.equal(h['a.com|https://a.com/mcp'].cuando, 'x', 'sin perder lo demás de la anotación');
  assert.equal(h['b.com|https://b.com/mcp'].estado, 'sin-servidor', 'una negativa del sitio no se toca');
  assert.equal(h['c.com|https://c.com/mcp'].estado, 'alcanzado');
  assert.equal(Object.keys(h).length, 3, 'ninguno vuelve a la cola: a los tres ya se les preguntó');
});

// ---------- EL GUARD DEL 3-dic: escribir el estado no puede PERDER mediciones ----------
// Esto no es un caso inventado: `gh pr merge --squash --delete-branch` cambió de rama en medio del
// trabajo y dejó en el disco la versión de 1.618 pares encima de la de 2.029 recién medida. La
// pasada siguiente leyó la vieja, probó 412 más y escribió 2.030: los alcanzados fueron de 637 a
// 512 sin un solo error y con el log de la pasada perfecto. Las pruebas van contra ESE defecto.

const tmpEstado = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'siembra-')), 'e.json');

test('`medidos` no cuenta los aplazados: son nuestro freno, no la respuesta de nadie', () => {
  const e = { hechos: { a: { estado: 'alcanzado' }, b: { estado: 'con-credencial' }, c: { estado: 'aplazado' } } };
  assert.equal(medidos(e), 2);
  assert.equal(medidos({ hechos: {} }), 0);
  assert.equal(medidos(undefined), 0);
});

test('EL DEFECTO REAL: escribir un estado con MENOS mediciones se niega y no toca el archivo', () => {
  const ruta = tmpEstado();
  // el archivo bueno: 3 mediciones
  const bueno = { cursor: 'z', hechos: { a: { estado: 'alcanzado' }, b: { estado: 'alcanzado' }, c: { estado: 'sin-servidor' } } };
  assert.equal(escribirEstado(bueno, ruta).ok, true);
  // lo que escribiría una pasada que arrancó de una versión vieja: 2 reales + muchos aplazados
  const regresado = { cursor: 'zz', hechos: { a: { estado: 'alcanzado' }, b: { estado: 'alcanzado' }, d: { estado: 'aplazado' }, e: { estado: 'aplazado' } } };
  const r = escribirEstado(regresado, ruta);
  assert.equal(r.ok, false, 'tiene que negarse: 2 mediciones no pueden pisar 3');
  assert.equal(r.antes, 3);
  assert.equal(r.ahora, 2);
  assert.match(r.razon, /borraría 1/);
  // Y lo que importa de verdad: el archivo quedó INTACTO.
  assert.deepEqual(JSON.parse(fs.readFileSync(ruta, 'utf8')), bueno);
});

test('un estado que CRECE se escribe normal, y uno igual también', () => {
  const ruta = tmpEstado();
  escribirEstado({ cursor: 'a', hechos: { a: { estado: 'alcanzado' } } }, ruta);
  assert.equal(escribirEstado({ cursor: 'b', hechos: { a: { estado: 'alcanzado' }, b: { estado: 'sin-servidor' } } }, ruta).ok, true);
  assert.equal(medidos(JSON.parse(fs.readFileSync(ruta, 'utf8'))), 2);
  // mismo número: no es un retroceso, y negarlo retendría trabajo bueno (una pasada de 0 nuevos).
  assert.equal(escribirEstado({ cursor: 'c', hechos: { a: { estado: 'alcanzado' }, b: { estado: 'sin-servidor' } } }, ruta).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(ruta, 'utf8')).cursor, 'c', 'el cursor sí avanza');
});

test('sin archivo previo no hay nada que perder: escribe', () => {
  const r = escribirEstado({ cursor: null, hechos: { a: { estado: 'alcanzado' } } }, tmpEstado());
  assert.equal(r.ok, true);
  assert.equal(r.medidos, 1);
});

test('`forzar` existe para reconciliar a mano, y no es el camino por defecto', () => {
  const ruta = tmpEstado();
  escribirEstado({ hechos: { a: { estado: 'alcanzado' }, b: { estado: 'alcanzado' } } }, ruta);
  assert.equal(escribirEstado({ hechos: { a: { estado: 'alcanzado' } } }, ruta).ok, false);
  assert.equal(escribirEstado({ hechos: { a: { estado: 'alcanzado' } } }, ruta, { forzar: true }).ok, true);
  assert.equal(medidos(JSON.parse(fs.readFileSync(ruta, 'utf8'))), 1, 'forzado SÍ pisa: para eso es');
});

test('la pasada no se anuncia guardada cuando el guard se negó', () => {
  // La línea que lo dice vive en la CLI; lo que se afirma acá es que exista y que salga con
  // código distinto de cero, porque un «listo» con el archivo sin escribir es el mismo defecto
  // del auditor que imprime FALLA y sale con cero.
  const src = fs.readFileSync(new URL('../scripts/sembrar-mcp.mjs', import.meta.url), 'utf8');
  assert.match(src, /ESTADO NO GUARDADO/);
  assert.match(src, /process\.exitCode = 1/);
  assert.match(src, /const guardado = escribirEstado\(estado\);/, 'la CLI tiene que MIRAR el resultado');
});
