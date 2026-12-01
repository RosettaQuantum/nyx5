// Verificacion CONTRA PRODUCCION de lo que cambio al desplegar los perfiles (1-dic-2026).
// Mira el EFECTO (si el paso se aplica, si el sobre llega), nunca la fila guardada.
// El remitente de un sobre del buzon vive en `m.envelope.from`, NO en `m.from`: la casa sirve el
// documento del almacen tal cual, y leer el campo equivocado da "no llego" con el sobre presente.
// Identidades de prueba con source `prueba-perfiles`: viven, no se borran.
import { Agent } from '../src/correo/agente.js';

const CASA = 'nyx5.com';
const EST = 'https://nyx5.com';
const sufijo = Math.random().toString(16).slice(2, 8);
const ok = [], mal = [];
const di = (b, t) => { (b ? ok : mal).push(t); console.log(`${b ? '  OK  ' : ' FALLA'}  ${t}`); };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const de = (m) => String(m?.envelope?.from || m?.from || '');
const cuerpo = (m) => m?.envelope?.content?.body ?? m?.content?.body ?? {};

const padre = Agent.create(`prueba-perfiles-${sufijo}@${CASA}`, EST);
await padre.register({ source: 'prueba-perfiles', inbox: { policy: 'open' } });
console.log(`padre:  ${padre.address}`);

const obrero = await padre.delegate('obrero', { perfil: 'ejecutor' });
console.log(`obrero: ${obrero.address}  ops=${JSON.stringify(obrero.card?.delegation?.scope?.ops)}`);
di(JSON.stringify(obrero.card?.delegation?.scope?.ops) === '["encargo:tomar","encargo:entregar"]',
  'el perfil ejecutor queda con tomar y entregar, y nada mas');

// 1. el ejecutor NO puede crear: rechazo SINCRONO en la puerta de salida, nombrando lo que falta
let rCrear = null;
try { await obrero.encargar(CASA, { concept: 'no deberia poder', assignee: padre.address, project: 'prueba-perfiles' }); }
catch (e) { rCrear = e.message; }
di(!!rCrear && /encargo:crear/.test(rCrear), `crear se rechaza nombrando el verbo: ${rCrear || 'NO HUBO RECHAZO'}`);

// 2. el padre (raiz, sin alcance) crea un encargo para el obrero. El aviso llega al buzon del OBRERO
await padre.encargar(CASA, { concept: 'medir los perfiles en produccion', detail: 'verificacion del despliegue', assignee: obrero.address, project: 'prueba-perfiles' });
let id = null;
for (let i = 0; i < 12 && !id; i++) {
  await dormir(3000);
  for (const m of await obrero.inbox({ limit: 30 })) {
    // el aviso trae el id del encargo en `body.encargo` como CADENA, no como objeto: `b.encargo?.id`
    // sobre una cadena da undefined, o sea "no llego" con el aviso delante.
    const b = cuerpo(m);
    const cand = typeof b.encargo === 'string' ? b.encargo : (b.encargo?.id || b.id);
    if (cand && String(cand).length > 8) { id = cand; break; }
  }
}
console.log(`encargo: ${id || '(sin id)'}`);

// 3. el ejecutor SI puede tomar: su permiso no es la razon de nada
let rTomar = 'no se intento (sin id)';
if (id) { rTomar = null; try { await obrero.encargoOp(CASA, { op: 'tomar', id }); } catch (e) { rTomar = e.message; } }
di(!!id && rTomar === null, `el ejecutor SI puede tomar: ${rTomar === null ? 'tomado sin rechazo' : rTomar}`);

// 4. y NO puede cerrar, y el PERMISO tiene que ser la razon (no el estado)
let rCerrar = 'no se intento (sin id)';
if (id) { rCerrar = null; try { await obrero.encargoOp(CASA, { op: 'cerrar', id }); } catch (e) { rCerrar = e.message; } }
di(!!rCerrar && /encargo:cerrar/.test(rCerrar), `cerrar se rechaza nombrando el verbo: ${rCerrar || 'NO HUBO RECHAZO'}`);

// 5. EL NIETO QUE NACIA MUDO: un delegado de un delegado CON alcance manda un sobre que LLEGA
const nieto = await obrero.delegate('sub', {});
console.log(`nieto:  ${nieto.address}  ops=${JSON.stringify(nieto.card?.delegation?.scope?.ops)}`);
let resuelve;
try { resuelve = (await nieto.resolver.locate(nieto.address)) ? 'OK' : 'vacio'; } catch (e) { resuelve = `FALLA: ${e.message}`; }
di(resuelve === 'OK', `el nieto se resuelve por la cadena de confianza: ${resuelve}`);

const envio = await nieto.send({ to: padre.address, body: 'el nieto ya no nace mudo' }).catch((e) => ({ error: e.message }));
let llego = 0, rebote = null;
for (let i = 0; i < 10 && !llego; i++) {
  await dormir(3000);
  for (const m of await padre.inbox({ limit: 40 })) {
    if (de(m) === nieto.address) llego++;
    if (/^postmaster@/.test(de(m))) { const t = JSON.stringify(cuerpo(m)); if (/sub\.obrero/.test(t)) rebote = t.slice(0, 220); }
  }
}
di(llego > 0, `el sobre del nieto LLEGA al padre: ${llego} sobre(s)${rebote ? ' · REBOTE: ' + rebote : ''}${envio?.error ? ' · envio: ' + envio.error : ''}`);

// 6. el nieto SIGUE acotado: hereda el alcance del padre y tampoco puede crear
let rNieto = null;
try { await nieto.encargar(CASA, { concept: 'el nieto tampoco', assignee: padre.address, project: 'prueba-perfiles' }); }
catch (e) { rNieto = e.message; }
di(!!rNieto && /encargo:crear/.test(rNieto), `el nieto hereda el limite: ${rNieto || 'NO HUBO RECHAZO'}`);

console.log(`\n${mal.length === 0 ? 'TODO VERDE' : 'HAY FALLAS'}: ${ok.length} ok, ${mal.length} fallan`);
if (mal.length) { for (const t of mal) console.log(`  - ${t}`); process.exit(1); }
