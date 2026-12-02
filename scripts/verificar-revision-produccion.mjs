// Verificacion CONTRA PRODUCCION del ciclo de revision (PR 28, 2-dic-2026).
// Mira el EFECTO: que el paso se aplique o se rechace, y que la entrega se VEA desde el tablero
// de quien revisa. No mira la fila guardada ni la respuesta del envio.
// Trampas ya medidas y respetadas aqui:
//  - el tablero devuelve sus filas en `filas`, NO en `rows`: leer el nombre equivocado da once
//    "FALLA" con el ciclo entero funcionando detras.
//  - el remitente de un sobre vive en `m.envelope.from`, NO en `m.from`.
//  - el aviso trae el id del encargo en `body.encargo` como CADENA, no como objeto.
//  - el id se copia COMPLETO: un id truncado sigue siendo cadena valida y el paso no mueve nada.
import { Agent } from '../src/correo/agente.js';

const CASA = 'nyx5.com';
const EST = 'https://nyx5.com';
const sufijo = Math.random().toString(16).slice(2, 8);
const ok = [], mal = [];
const di = (b, t) => { (b ? ok : mal).push(t); console.log(`${b ? '  OK  ' : ' FALLA'}  ${t}`); };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const cuerpo = (m) => m?.envelope?.content?.body ?? m?.content?.body ?? {};
const ENLACE = 'https://github.com/RosettaQuantum/nyx5/pull/28';

const pide = Agent.create(`prueba-revision-${sufijo}@${CASA}`, EST);
await pide.register({ source: 'prueba-revision', inbox: { policy: 'open' } });
const hace = await pide.delegate('obrero', { perfil: 'ejecutor' });
console.log(`pide: ${pide.address}\nhace: ${hace.address}`);

const sobre = await pide.encargar(CASA, { concept: 'medir la revision en produccion', detail: 'verificacion del despliegue del PR 28', assignee: hace.address, project: 'prueba-revision' });
const id = sobre?.id;
console.log(`encargo: ${id}  (${String(id).length} caracteres)`);
di(String(id).length === 36, 'el id del encargo viene completo del envio');

// espera a que la casa lo haya creado
let fila = null;
for (let i = 0; i < 12 && !fila; i++) { await dormir(2500); fila = (await pide.tablero(CASA))?.filas?.find((r) => r.id === id) || null; }
di(!!fila, `el encargo existe en el tablero (${fila?.state || 'ausente'})`);

await hace.encargoPaso(CASA, 'tomar', id);
await dormir(4000);

// 1. entregar SIN resultado: lo rechaza la MAQUINA DE ESTADOS, no el cliente
let sinUrl = null;
try { await hace.encargoPaso(CASA, 'entregar', id, { note: 'listo pero sin decir donde' }); } catch (e) { sinUrl = e.message; }
await dormir(4000);
let f = (await pide.tablero(CASA))?.filas?.find((r) => r.id === id);
di(f?.state === 'working', `entregar sin resultado no mueve el encargo (${f?.state}) ${sinUrl ? `| rechazo: ${sinUrl}` : ''}`);

// 2. entregar CON resultado y nota
await hace.encargoPaso(CASA, 'entregar', id, { note: 'la demo del ciclo, medida en produccion', url: ENLACE });
for (let i = 0; i < 12; i++) { await dormir(2500); f = (await pide.tablero(CASA))?.filas?.find((r) => r.id === id); if (f?.state === 'input-required') break; }
di(f?.state === 'input-required', `entregar con resultado mueve a input-required (${f?.state})`);
di(f?.entrega?.url === ENLACE, `QUIEN REVISA VE EL ENLACE en su tablero: ${f?.entrega?.url || 'ausente'}`);
di(!!f?.entrega?.note, `y la nota de que se hizo: ${f?.entrega?.note || 'ausente'}`);
di(f?.entregas === 1, `cuenta una entrega (${f?.entregas})`);

// 3. devolver sin observaciones: rechazado
let sinNota = null;
try { await pide.encargoPaso(CASA, 'devolver', id); } catch (e) { sinNota = e.message; }
await dormir(4000);
f = (await pide.tablero(CASA))?.filas?.find((r) => r.id === id);
di(f?.state === 'input-required', `devolver sin observaciones no mueve el encargo (${f?.state}) ${sinNota ? `| rechazo: ${sinNota}` : ''}`);

// 4. devolver CON observaciones: vuelve a working, cuenta la ronda, y la entrega no se pierde
await pide.encargoPaso(CASA, 'devolver', id, { note: 'falta el caso del tope de rondas' });
for (let i = 0; i < 12; i++) { await dormir(2500); f = (await pide.tablero(CASA))?.filas?.find((r) => r.id === id); if (f?.state === 'working') break; }
di(f?.state === 'working', `devolver con observaciones vuelve a working (${f?.state})`);
di(f?.rondas === 1, `cuenta la ronda (${f?.rondas})`);
di(!!f?.devuelto?.note, `y deja que hay que cambiar: ${f?.devuelto?.note || 'ausente'}`);
di(f?.entregas === 1, `la entrega anterior NO se perdio: entregas=${f?.entregas}`);

// 5. el aviso de la devolucion llega al ejecutor con la observacion dentro
let aviso = null;
for (let i = 0; i < 10 && !aviso; i++) {
  await dormir(3000);
  for (const m of await hace.inbox({ limit: 40 })) {
    const b = cuerpo(m);
    const cand = typeof b.encargo === 'string' ? b.encargo : (b.encargo?.id || b.id);
    if (cand === id && b.step === 'devolver') { aviso = b; break; }
  }
}
di(!!aviso, 'el aviso de la devolucion llega al buzon del ejecutor');
di(!!aviso?.nota, `y trae la observacion sin tener que pedir el tablero: ${aviso?.nota || 'ausente'}`);
di(aviso?.rondas === 1, `y la ronda en que va (${aviso?.rondas})`);

console.log(`\n${ok.length} ok, ${mal.length} fallan`);
if (mal.length) { for (const t of mal) console.log(`  FALLA  ${t}`); process.exit(1); }
