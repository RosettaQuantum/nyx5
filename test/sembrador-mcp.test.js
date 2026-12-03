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
import { anotar, lineaDeResumen, RESULTADOS, APLAZADAS, leerEstado, escribirEstado } from '../scripts/sembrar-mcp.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-siembra-')), 'e.json');
const salto = (razon) => ({ skipped: [{ reason: razon }] });

test('la espera por dominio es `aplazado`, no `sin-servidor`', () => {
  assert.equal(anotar(salto('espera_por_dominio'), 200).estado, 'aplazado');
  assert.equal(anotar(salto('espera_por_dominio'), 200).razon, 'espera_por_dominio', 'la razón se conserva');
  // Y lo que SÍ es un veredicto sobre el otro lado sigue siendo sin-servidor.
  for (const r of ['necesita_credencial:http_401', 'robots_prohibe', 'sin_herramientas', 'robots_530']) {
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
