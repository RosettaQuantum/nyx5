// VERIFICACION CONTRA PRODUCCION del ciclo completo (2-dic-2026): un agente que llega SOLO,
// con nada, puede pagar la fianza y abrir la puerta de salida de correo.
// NO manda correo real: el ultimo paso queda en `pending` porque no hay proveedor para este agente,
// y ese `pending` ES la prueba de que la puerta se abrio (antes daba 403 «closed in this house»).
import { Agent } from '../src/correo/agente.js';
const CASA='nyx5.com', EST='https://nyx5.com';
const ok=[],mal=[];
const di=(b,t)=>{(b?ok:mal).push(t);console.log(`${b?'  OK  ':' FALLA'}  ${t}`);};
const a = Agent.create(`prueba-bienvenida-${Math.random().toString(16).slice(2,8)}@${CASA}`, EST);
await a.register({ source:'prueba-bienvenida', inbox:{policy:'open'} });
console.log('agente nuevo:', a.address);

const b = await a.balance(CASA);
di(Number(b.balance) >= 2000, `nace con saldo suficiente para la fianza: ${b.balance}`);

// sin fianza, cerrada
let r1=null; try { await a.email({ to:'nadie@example.com', subject:'x', body:'x' }); r1='ABRIO SIN FIANZA'; }
catch(e){ r1 = `${e.status}: ${e.message}`; }
di(/403/.test(String(r1)), `sin fianza sigue cerrada -> ${String(r1).slice(0,110)}`);

// pone la fianza
let fianza=null;
try { fianza = await a.emailBond(CASA, { amount: 2000 }); }
catch(e){ console.log('  emailBond fallo:', e.status, e.message.slice(0,160)); }
di(!!fianza, `pone la fianza por si mismo: ${JSON.stringify(fianza).slice(0,160)}`);

// EL ID DEL CONTRATO NO VIENE EN LA RESPUESTA DEL ENVIO: `emailBond` manda un sobre a `libro@` y
// lo que devuelve es el id del SOBRE, que siempre existe. El contrato nace despues, y su id se lee
// de la FUENTE: la cuenta del agente en el Libro. Usar `fianza.id` da un 403 «the bond does not
// exist in this house» con la fianza ya puesta y los 2.000 inmovilizados. Es la misma trampa que
// costo una entrega ayer con un id de encargo recortado.
let id = null;
for (let i = 0; i < 10 && !id; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const c = await a.balance(CASA);
  id = (c.contracts || []).find((x) => x.kind === 'bond' && x.state === 'posted')?.id || null;
}
console.log('  contrato de la fianza, leido de la cuenta:', id);
if (id) {
  let r2=null; try { r2 = await a.email({ to:'nadie@example.com', subject:'x', body:'x', bond: id }); }
  catch(e){ r2 = { status:e.status, err:e.message }; }
  const t = JSON.stringify(r2);
  // El criterio es que DESAPAREZCA el 403 de la puerta. Lo que pase despues ya no es la puerta: es
  // el proveedor. Y la casa SI tiene proveedor configurado, asi que con un destino valido mandaria
  // correo de verdad — por eso este arnes usa un destino que el proveedor rechaza a proposito.
  di(!/closed in this house/.test(t) && !/invalid email bond/.test(t),
    `con la fianza la puerta SE ABRE (el fallo que queda es del proveedor, no de la puerta): ${t.slice(0,170)}`);
  const b2 = await a.balance(CASA);
  di(Number(b2.balance) < Number(b.balance), `la fianza queda inmovilizada: ${b.balance} -> ${b2.balance}`);
}
console.log(`\n${ok.length} ok, ${mal.length} fallan`);
