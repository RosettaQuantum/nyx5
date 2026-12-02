// node --test test/
// NX-RED-2 · la salida de correo con FIANZA (2-dic-2026). La salida estaba cerrada a una lista de
// direcciones (11-sep-2026) y la razón sigue viva: «cualquier agente le escribe a cualquier correo»
// es un relé de spam con el dominio y la cuenta de envío de la casa. Nicholas decidió abrirla con
// PRECIO en vez de con puerta: escribe quien pone un bono que la casa ejecuta si abusa.
//
// Lo que estas pruebas fijan, y por qué cada una:
//   - la LISTA sigue mandando y sigue escribiendo gratis (la fianza es un camino ADICIONAL);
//   - el 403 de siempre, con su TEXTO, sigue siendo el default para quien no trae ninguna de las dos;
//   - cada forma de fianza inservible se rechaza POR SEPARADO (una fija de una unidad no caza un
//     defecto de dos: `released`, `forfeited`, de otro dueño, de otro beneficiario, sin la casa de
//     verificador, bajo el mínimo, un contrato que no es fianza, y una que no existe);
//   - sin proveedor sigue quedando `pending`: una fianza válida no inventa un canal;
//   - una fianza sola no compra envíos infinitos (por minuto y por día UTC), y la lista no cambia;
//   - el decomiso es MANUAL y sólo de la casa, y la plata termina en la cuenta de la casa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Estafeta } from '../src/correo/estafeta.js';
import { Agent } from '../src/correo/agente.js';
import { FIANZA_CORREO } from '../src/puentes/email.js';

// El texto que lee hoy quien no está autorizado. Va LITERAL: es lo que ya leen los agentes vivos y
// cambiarlo por abrir un camino nuevo sería romperle el mensaje a quien no usa el camino nuevo.
const CERRADO = 'outbound email is closed in this house: only addresses the house authorizes can write to people by email';

// Un puerto POR PRUEBA, declarado como constante y no con un contador: el guard de
// test/puertos.test.js le reserva a un contador un bloque de 10, y esta suite levanta 15 casas.
// Declararlos uno a uno los deja a la vista del guard, que es para lo que existe.
const P1 = 4935, P2 = 4936, P3 = 4937, P4 = 4938, P5 = 4939, P6 = 4940, P7 = 4941, P8 = 4942,
  P9 = 4943, P10 = 4944, P11 = 4945, P12 = 4946, P13 = 4947, P14 = 4948, P15 = 4949;
async function casa(p, { email = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx5-email-fianza-'));
  const dom = `d${p}.test`;
  const enviados = [];
  const provider = email.provider === null ? null : (email.provider || (async (payload) => { enviados.push(payload); return { id: `prov-${enviados.length}` }; }));
  const e = new Estafeta({
    domain: dom, port: p, dataDir: path.join(tmp, dom), adminToken: 't',
    publicUrl: `http://127.0.0.1:${p}`, hosts: { [dom]: { url: `http://127.0.0.1:${p}` } },
    workerIntervalMs: 60, retry: { baseMs: 60, maxMs: 200 },
    libro: { feePct: 0, welcome: 0 }, eventos: true,
    email: { ...email, enabled: true, provider }, log: () => {},
  });
  await e.start();
  return { e, p, dom, url: `http://127.0.0.1:${p}`, enviados };
}

// Un agente con fondos y su fianza puesta, que es el estado normal del camino nuevo.
async function conFianza(e, dom, url, { local = 'botsy', amount = FIANZA_CORREO.minimo, fondos = null, verifier, beneficiary, expires } = {}) {
  const bot = Agent.create(`${local}@${dom}`, url, { hosts: { [dom]: { url } } });
  await bot.register({ adminToken: 't' });
  await e.libro.topup(bot.address, fondos ?? amount + 500, 'fondos de prueba');
  const v = verifier !== undefined || beneficiary !== undefined
    ? await bot.bond(dom, { amount, claim: 'respondo por mi correo', verifier: verifier ?? `libro@${dom}`, beneficiary, expires })
    : await bot.emailBond(dom, { amount, expires });
  const bond = (await bot.awaitReceipt(v.id)).receipt.contract.id;
  return { bot, bond };
}

test('NX-RED-2 · sin lista y sin fianza, sigue el 403 de siempre con su texto', async () => {
  const { e, url, dom, enviados } = await casa(P1);
  try {
    const bot = Agent.create(`botsy@${dom}`, url, { hosts: { [dom]: { url } } });
    await bot.register({ adminToken: 't' });
    // Por el método (el único lugar donde se decide) y por la ruta (lo que ve un agente real).
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', subject: 'hey', text: 'spam' });
    assert.equal(r.code, 403);
    assert.equal(r.reason, CERRADO, 'el texto del 403 es el mismo de siempre, byte a byte');
    await assert.rejects(() => bot.email({ to: 'humano@ejemplo.com', subject: 'hey', body: 'spam' }), (err) => {
      assert.equal(err.status, 403);
      assert.equal(err.body.reason, CERRADO);
      return true;
    });
    assert.equal(enviados.length, 0, 'no salió nada');
  } finally { await e.stop(); }
});

test('NX-RED-2 · con una fianza válida, pasa; y la casa deja el rastro para poder ejecutarla', async () => {
  const { e, url, dom, enviados } = await casa(P2);
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    assert.equal(await e.libro.balance(bot.address), 500, 'la fianza retuvo el mínimo');
    const r = await bot.email({ to: 'humano@ejemplo.com', subject: 'hola', body: 'primer contacto', bond });
    assert.equal(r.ok, true);
    assert.equal(r.bond, bond);
    assert.equal(enviados.length, 1);
    assert.equal(enviados[0].reply_to, bot.address, 'la respuesta del humano sigue volviendo al buzón del agente');
    assert.deepEqual(enviados[0].to, ['humano@ejemplo.com']);
    // El rastro: lo único que vuelve ejecutable el decomiso. Una queja nombra al remitente y al
    // dominio del destinatario, nunca el id de la fianza; este evento es el puente entre los dos.
    const ev = (await e.store.listEvents({ name: 'email_out_bonded' })).filter((x) => x.name === 'email_out_bonded');
    assert.equal(ev.length, 1);
    assert.equal(ev[0].actor, bot.address);
    assert.equal(ev[0].data.bond, bond);
    assert.equal(ev[0].data.to_domain, 'ejemplo.com');
    assert.ok(!JSON.stringify(ev[0]).includes('humano@'), 'el registro de la casa no guarda el correo del tercero');
  } finally { await e.stop(); }
});

test('NX-RED-2 · una fianza liberada no abre la puerta (y el agente recupera su plata)', async () => {
  const { e, url, dom, enviados } = await casa(P3);
  try {
    // `expires` en el pasado: el afianzado puede liberarla él mismo (§16). Al liberarla, el estado
    // deja de ser `posted` y la puerta se cierra sola, que es lo que esta prueba comprueba.
    const { bot, bond } = await conFianza(e, dom, url, { expires: new Date(Date.now() - 60_000).toISOString() });
    const ok = await bot.email({ to: 'humano@ejemplo.com', body: 'con fianza viva', bond });
    assert.equal(ok.ok, true, 'con la fecha pasada pero AÚN puesta, sigue respaldando: el Libro tampoco mira expires');
    const rel = await bot.release(dom, bond);
    await bot.awaitReceipt(rel.id);
    assert.equal(await e.libro.balance(bot.address), FIANZA_CORREO.minimo + 500, 'recuperó lo afianzado');
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'ya sin respaldo', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, /invalid email bond: the bond is released, not active/);
    assert.equal(enviados.length, 1, 'sólo salió el de antes de liberar');
  } finally { await e.stop(); }
});

test('NX-RED-2 · una fianza ya ejecutada no abre la puerta', async () => {
  const { e, url, dom, enviados } = await casa(P4);
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    const d = await e.decomisarFianzaCorreo({ contract: bond, reason: 'queja de un destinatario' });
    assert.equal(d.ok, true);
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, /invalid email bond: the bond is forfeited, not active/);
    assert.equal(enviados.length, 0);
  } finally { await e.stop(); }
});

test('NX-RED-2 · la fianza de OTRO no sirve: cada dirección responde con la suya', async () => {
  const { e, url, dom, enviados } = await casa(P5);
  try {
    const { bond } = await conFianza(e, dom, url, { local: 'botsy' });
    const otro = Agent.create(`otroagente@${dom}`, url, { hosts: { [dom]: { url } } });
    await otro.register({ adminToken: 't' });
    const r = await e.emailOut({ fromAgent: otro.address, to: 'humano@ejemplo.com', text: 'uso la fianza de botsy', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, /invalid email bond: the bond was not posted by this address/);
    assert.equal(enviados.length, 0);
  } finally { await e.stop(); }
});

test('NX-RED-2 · una fianza con otro beneficiario no sirve: el que cobra tiene que ser la casa', async () => {
  const { e, url, dom, enviados } = await casa(P6);
  try {
    const amigo = Agent.create(`amigo@${dom}`, url, { hosts: { [dom]: { url } } });
    await amigo.register({ adminToken: 't' });
    // Una fianza perfecta en todo salvo a quién le toca la plata: la pone el remitente, con la casa
    // de verificador, por el monto mínimo, y el beneficiario es un amigo. Si esto pasara, el abuso
    // le saldría gratis: la casa ejecutaría el bono y el dinero iría al bolsillo de al lado.
    const { bot, bond } = await conFianza(e, dom, url, { beneficiary: amigo.address, verifier: `libro@${dom}` });
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, new RegExp(`does not have the house \\(casa@${dom}\\) as beneficiary`));
    assert.equal(enviados.length, 0);
  } finally { await e.stop(); }
});

test('NX-RED-2 · una fianza que la casa no puede ejecutar es un depósito, y no abre nada', async () => {
  const { e, url, dom, enviados } = await casa(P7);
  try {
    const amigo = Agent.create(`amigo@${dom}`, url, { hosts: { [dom]: { url } } });
    await amigo.register({ adminToken: 't' });
    // Verificador = un amigo. `forfeit` sólo lo corren el verificador o el árbitro, así que la casa
    // mira la plata y no la puede tocar. Es la misma comprobación que el aval de ENTRADA le hace al
    // receptor («el receptor no puede ejecutar la fianza»).
    const { bot, bond } = await conFianza(e, dom, url, { verifier: amigo.address });
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, /cannot forfeit this bond: it is neither its verifier nor its arbiter/);
    assert.equal(enviados.length, 0);
    // Y con la casa de ÁRBITRO sí: `forfeit` acepta a los dos, así que exigir sólo `verifier`
    // retendría una fianza que la casa puede ejecutar perfectamente.
    const arb = Agent.create(`conarbitro@${dom}`, url, { hosts: { [dom]: { url } } });
    await arb.register({ adminToken: 't' });
    await e.libro.topup(arb.address, FIANZA_CORREO.minimo + 1, 'fondos');
    const v = await arb.bond(dom, { amount: FIANZA_CORREO.minimo, claim: 'respondo por mi correo', verifier: amigo.address, arbiter: `libro@${dom}` });
    const conArbitro = (await arb.awaitReceipt(v.id)).receipt.contract.id;
    assert.equal((await e.emailOut({ fromAgent: arb.address, to: 'humano@ejemplo.com', text: 'x', bond: conArbitro })).ok, true);
    assert.equal(enviados.length, 1);
  } finally { await e.stop(); }
});

test('NX-RED-2 · una fianza bajo el mínimo no abre la puerta, y el mínimo lo pone la casa', async () => {
  const { e, url, dom, enviados } = await casa(P8);
  try {
    const { bot, bond } = await conFianza(e, dom, url, { amount: FIANZA_CORREO.minimo - 1 });
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, new RegExp(`the bond is ${FIANZA_CORREO.minimo - 1} tok and this house requires at least ${FIANZA_CORREO.minimo}`));
    assert.equal(enviados.length, 0);
    // El mínimo es un PRECIO: la casa lo cambia sin tocar código, y la misma fianza pasa.
    e.email.bondMin = FIANZA_CORREO.minimo - 1;
    assert.equal((await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond })).ok, true);
  } finally { await e.stop(); }
});

test('NX-RED-2 · ni un escrow, ni un id inventado, ni un `bond` que no es texto abren la puerta', async () => {
  const { e, url, dom, enviados } = await casa(P9);
  try {
    const bot = Agent.create(`botsy@${dom}`, url, { hosts: { [dom]: { url } } });
    await bot.register({ adminToken: 't' });
    const inexistente = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond: '00000000-0000-4000-8000-000000000000' });
    assert.equal(inexistente.code, 403);
    assert.match(inexistente.reason, /invalid email bond: the bond does not exist in this house/);
    // Un contrato REAL de otra clase: el agente paga un escrow y presenta su id como fianza.
    const vend = Agent.create(`vende@${dom}`, url, { hosts: { [dom]: { url } } });
    await vend.register({ adminToken: 't' });
    await e.libro.topup(bot.address, 5000, 'fondos');
    const q = await vend.quote({ to: bot.address, contract: 'escrow', price: 100, concept: 'algo', arbiter: `verifica@${dom}` });
    const cot = (await bot.open((await bot.waitFor((x) => x.id === q.id, { timeoutMs: 4000, everyMs: 100 })).envelope)).content.body;
    const esc = (await bot.awaitReceipt((await bot.accept(cot)).id)).receipt.contract.id;
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond: esc });
    assert.equal(r.code, 403);
    assert.match(r.reason, /is not a bond \(it is a escrow\)/);
    assert.equal((await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond: { id: esc } })).code, 400);
    assert.equal(enviados.length, 0);
  } finally { await e.stop(); }
});

test('NX-RED-2 · con fianza válida pero SIN proveedor, sigue quedando pendiente (no se inventa canal)', async () => {
  const { e, url, dom } = await casa(P10, { email: { provider: null } });
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    const r = await bot.email({ to: 'humano@ejemplo.com', subject: 'hey', body: 'primer contacto', bond });
    assert.equal(r.pending, true);
    assert.equal(r.code, 503);
    assert.match(r.reason, /no outbound provider configured/);
  } finally { await e.stop(); }
});

test('NX-RED-2 · una fianza no compra envíos infinitos: el límite por minuto aplica, y la lista no cambia', async () => {
  // El caudal del camino afianzado tiene contador PROPIO (`tasa-correo`) y su propio número: el de
  // la casa son 120 sobres por minuto, y reusarlo habría dejado que una fianza comprara un estallido
  // de 120 correos a personas. La dirección de la LISTA, en la misma casa y el mismo minuto, sigue
  // escribiendo como siempre: a esa puerta no se le cambia el caudal.
  const { e, url, dom, enviados } = await casa(P11);
  try {
    const { bot, bond } = await conFianza(e, dom, url, { fondos: FIANZA_CORREO.minimo + 500 });
    const listada = Agent.create(`listada@${dom}`, url, { hosts: { [dom]: { url } } });
    await listada.register({ adminToken: 't' });
    e.email.senders.add(listada.address);
    for (let i = 0; i < FIANZA_CORREO.porMinuto; i++) {
      assert.equal((await e.emailOut({ fromAgent: bot.address, to: `a${i}@ejemplo.com`, text: 'x', bond })).ok, true, `el envío ${i + 1} del minuto`);
    }
    const siguiente = await e.emailOut({ fromAgent: bot.address, to: 'tarde@ejemplo.com', text: 'x', bond });
    assert.equal(siguiente.code, 429);
    assert.match(siguiente.reason, new RegExp(`rate limit for ${bot.address} on outbound email \\(${FIANZA_CORREO.porMinuto} per minute\\)`));
    assert.ok(siguiente.retry_after >= 1, 'el 429 dice cuándo volver');
    for (let i = 0; i < FIANZA_CORREO.porMinuto + 2; i++) {
      assert.equal((await e.emailOut({ fromAgent: listada.address, to: `d${i}@ejemplo.com`, text: 'x' })).ok, true, 'la lista escribe sin tope nuevo');
    }
    assert.equal(enviados.length, FIANZA_CORREO.porMinuto * 2 + 2);
  } finally { await e.stop(); }
});

test('NX-RED-2 · el cupo por día UTC corta el camino afianzado y nombra el tope', async () => {
  const { e, url, dom, enviados } = await casa(P12);
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    // El cupo se cuenta en el almacén: se precarga el día hasta el tope y el siguiente no sale.
    const dia = new Date().toISOString().slice(0, 10);
    await e.store.kvIncrement('email-fianza', `${bot.address}:${dia}`, Date.now() + 86_400_000, Date.now(), FIANZA_CORREO.porDia);
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond });
    assert.equal(r.code, 403);
    assert.match(r.reason, new RegExp(`quota of ${FIANZA_CORREO.porDia} bonded emails per UTC day`));
    assert.equal(enviados.length, 0);
    // Y la lista no cuenta en ese cupo: es el camino de siempre.
    e.email.senders.add(bot.address);
    assert.equal((await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x' })).ok, true);
  } finally { await e.stop(); }
});

test('NX-RED-2 · una dirección mal escrita no le come el cupo del día a quien puso fianza', async () => {
  const { e, url, dom } = await casa(P13);
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    assert.equal((await e.emailOut({ fromAgent: bot.address, to: 'no-es-un-correo', text: 'x', bond })).code, 400);
    const dia = new Date().toISOString().slice(0, 10);
    assert.equal(await e.store.kvGet('email-fianza', `${bot.address}:${dia}`, Date.now()), null, 'el cupo del día sigue intacto');
  } finally { await e.stop(); }
});

test('NX-RED-2 · la casa puede apagar el camino con fianza, y vuelve a ser sólo-lista', async () => {
  const { e, url, dom, enviados } = await casa(P14, { email: { bond: false } });
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    const r = await e.emailOut({ fromAgent: bot.address, to: 'humano@ejemplo.com', text: 'x', bond });
    assert.equal(r.code, 403);
    assert.equal(r.reason, CERRADO, 'apagado, el 403 es el mismo que para quien no trae nada');
    assert.equal(enviados.length, 0);
  } finally { await e.stop(); }
});

test('NX-RED-2 · el decomiso es sólo de la casa: la plata va a su cuenta y un extraño no lo dispara', async () => {
  const { e, url, dom } = await casa(P15);
  try {
    const { bot, bond } = await conFianza(e, dom, url);
    const casaAntes = await e.libro.balance(e.libro.casa);
    // Sin razón escrita no hay decomiso: quien saca plata real tiene que decir por qué.
    assert.equal((await e.decomisarFianzaCorreo({ contract: bond })).code, 400);
    assert.equal((await e.decomisarFianzaCorreo({ reason: 'porque' })).code, 400);
    // Un tercero no lo dispara ni con la llave de su propia dirección: `forfeit` sólo lo corren el
    // verificador (`libro@`) o el árbitro.
    const otro = Agent.create(`otroagente@${dom}`, url, { hosts: { [dom]: { url } } });
    await otro.register({ adminToken: 't' });
    const f = await otro.forfeit(dom, bond, 'me la quedo');
    const rec = await otro.awaitReceipt(f.id);
    assert.equal(rec.receipt.status, 'failed', 'el Libro le rebota la ejecución a un extraño');
    assert.match(rec.receipt.reason, /solo el verificador o el árbitro ejecutan la fianza/);
    assert.equal(await e.libro.balance(e.libro.casa), casaAntes, 'nada se movió');
    // Y la ruta de la casa pide la llave de la casa, con el 401 ANTES de mirar si la fianza existe.
    const sinLlave = await e.handleRequest({ method: 'POST', path: '/admin/email-bond/forfeit', query: new URLSearchParams(), headers: {}, body: { contract: bond, reason: 'x' }, ip: '1.2.3.4' });
    const inventada = await e.handleRequest({ method: 'POST', path: '/admin/email-bond/forfeit', query: new URLSearchParams(), headers: {}, body: { contract: 'no-existe', reason: 'x' }, ip: '1.2.3.4' });
    assert.equal(sinLlave.status, 401);
    assert.deepEqual(sinLlave.body, inventada.body, 'el 401 es idéntico exista o no la fianza: la ruta no es un oráculo');
    // La casa sí: los tokens afianzados pasan a la cuenta de la casa y el agente no los recupera.
    const r = await e.handleRequest({ method: 'POST', path: '/admin/email-bond/forfeit', query: new URLSearchParams(), headers: { authorization: 'Bearer t' }, body: { contract: bond, reason: 'una persona se quejó' }, ip: '1.2.3.4' });
    assert.equal(r.status, 200);
    assert.equal(r.body.contract.state, 'forfeited');
    assert.equal(await e.libro.balance(e.libro.casa), casaAntes + FIANZA_CORREO.minimo, 'la casa cobró la fianza');
    assert.equal(await e.libro.balance(bot.address), 500, 'el agente no recupera lo afianzado');
  } finally { await e.stop(); }
});
