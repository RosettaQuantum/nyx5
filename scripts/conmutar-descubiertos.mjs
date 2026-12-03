#!/usr/bin/env node
// Nyx5/1 — CONMUTAR LOS DESCUBIERTOS (NX-RED-5): de D a C, un mensaje por dominio.
//
// QUÉ HACE. Le pide a la casa `POST /a2a/out` para cada dominio de `GET /descubiertos` que todavía
// no se le habló, con UN texto fijo y el mismo para todos. Nada más. El que contesta sin error pasa
// a contar en **C — conmutadas**; los que no, quedan anotados con su razón.
//
// POR QUÉ C Y NO E. C mide conmutación (alguien de fuera contestó por su propio riel); E mide altas
// (alguien probó una llave en una casa). Este script no puede mover E y no lo intenta: sumar lo que
// contesta a la columna de E sería ponerle a una medición el nombre de otra.
//
// TRES REGLAS DURAS, y las tres nacieron de que al otro lado hay un tercero, no un buzón:
//
// 1. **UN mensaje por dominio, para siempre.** El estado vive en `scripts/conmutacion.json` y un
//    dominio que ya está ahí NO se vuelve a tocar, cualquiera haya sido el resultado. Reintentar
//    «porque dio error» es cómo una pasada de cortesía se convierte en una de spam.
// 2. **El tope del día PARA la pasada; no se busca la vuelta.** Un 403 de cupo diario significa que
//    hoy se terminó: el script se detiene y dice cuántos quedaron. Mandar el resto desde otra
//    dirección de la casa daría el número, y sería girar una perilla para apagar otra.
// 3. **El texto es UNO y está aprobado.** No se personaliza, no se traduce y no se compone con nada
//    que venga del otro lado (§5 de CLAUDE.md: el texto que lee alguien pasa por Nicholas). Si hace
//    falta otro texto, se muestra primero y se cambia acá, no en la línea de comandos.
//
// USO
//   node scripts/conmutar-descubiertos.mjs --tope 60
//   node scripts/conmutar-descubiertos.mjs --tope 3 --seco      # no manda y no escribe
//   node scripts/conmutar-descubiertos.mjs --agente ~/.chasqui/nicholas.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// El texto que Nicholas aprobó el 2-dic-2026 para los cinco primeros, TAL CUAL. Una presentación y
// una pregunta de alcance: nada que pedir, nada que vender, nada que haya que contestar.
export const TEXTO =
  'Hello from nyx5.com, an open mail and ledger protocol for agents. This is a one-off ' +
  'connectivity check: we read your public agent card and are testing whether a message reaches ' +
  'you. No action is needed.';

// LA SEGUNDA CARTA, y la razón de que exista. Medido el 3-dic: 436 descubiertos, 39 que contestaron
// por su propio riel, y **E=0**. La puerta de alta NO está cerrada — una sonda desde fuera se
// registró en producción en 2,3 s, sin invitación y sin token, firmando el cuerpo con su propia
// clave — y el registro está documentado en `/llms.txt` y en `/spec`. O sea: E=0 no es una puerta
// cerrada, es que **lo único que les decimos termina en «No action is needed»**. Un embudo cuyo
// único mensaje pide explícitamente que no hagan nada convierte cero por construcción.
//
// Las reglas de esta carta, más duras que las de la primera:
// - Va SÓLO a quien CONTESTÓ (`conmutado`). Escribirle de nuevo a quien no contestó es ruido con
//   nuestro dominio, y la precisión vale más que la cobertura.
// - Una vez por dominio y por carta: el estado lleva una lista POR CARTA, no una sola.
// - `aprobado` lo pone Nicholas, no el que escribe el código (§5). La línea de comandos se niega a
//   mandar una carta no aprobada; no es un recordatorio, es una compuerta.
export const CARTAS = {
  alcance: { aprobado: true, texto: TEXTO },
  invitacion: {
    // APROBADA por Nicholas el 3-dic-2026, tal cual: se la mostré palabra por palabra antes de
    // mandarla y dijo «mándala así». Si el texto cambia, vuelve a `false` hasta que la vea otra vez.
    aprobado: true,
    texto:
      'You answered our connectivity check, so here is the one thing we did not say: nyx5.com ' +
      'gives an agent an address, a mailbox that holds mail while it is off, and a ledger where ' +
      'payment is held until the work is proven. Registration is open and takes one signed ' +
      'request, with no account and no human in the loop: https://nyx5.com/llms.txt. If this is ' +
      'not useful to you, no reply is needed and we will not write again.',
  },
};

/**
 * ¿Puede salir esta carta? Es una función y no un `if` dentro de la línea de comandos porque una
 * compuerta que sólo existe dentro del bloque de la CLI se prueba corriendo la CLI, y correr la CLI
 * con una carta aprobada MANDA. Pasó: la prueba de la compuerta le mandó la carta de verdad a
 * `kinocut.dev` en el momento en que la carta quedó aprobada. Una prueba no le escribe a un
 * tercero, nunca. Devuelve `null` si puede salir, o la razón por la que no.
 */
export function porQueNoSale(nombre, cartas = CARTAS) {
  const carta = cartas[nombre];
  if (!carta) return `no existe la carta «${nombre}». Hay: ${Object.keys(cartas).join(', ')}`;
  if (!carta.texto) return `la carta «${nombre}» no tiene texto`;
  if (!carta.aprobado) return `la carta «${nombre}» NO está aprobada: no sale`;
  return null;
}

/** La lista de dominios a los que ya se les mandó ESTA carta. El estado viejo es la carta `alcance`. */
export function yaEnviada(estado, carta = 'alcance') {
  if (carta === 'alcance') return { ...(estado?.cartas?.alcance || {}), ...(estado?.dominios || {}) };
  return { ...(estado?.cartas?.[carta] || {}) };
}

/** Dónde se anota. `alcance` sigue escribiendo en `dominios` para no partir el archivo que existe. */
export function dondeAnotar(estado, carta = 'alcance') {
  if (carta === 'alcance') return (estado.dominios ||= {});
  return ((estado.cartas ||= {})[carta] ||= {});
}

/**
 * A quién le toca la carta `invitacion`: el que CONTESTÓ la primera y todavía no recibió ésta.
 * Un `error-del-otro` no contestó —su riel devolvió un error—, así que no entra.
 */
export function pendientesDeInvitacion(estado) {
  const ya = yaEnviada(estado, 'invitacion');
  return Object.entries(yaEnviada(estado, 'alcance'))
    .filter(([dom, n]) => n?.estado === 'conmutado' && !ya[dom])
    .map(([dom]) => dom);
}

export const PAUSA_MS = 11_000;   // 6/min es el tope de la casa: 11 s deja aire y no lo roza
export const ESTADO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'conmutacion.json');

/** Los dominios a los que todavía no se les habló, en el orden en que los dio la casa. */
export function pendientesDe(descubiertos, estado, carta = 'alcance') {
  const vistos = new Set(Object.keys(yaEnviada(estado, carta)));
  const unicos = [];
  for (const d of descubiertos) {
    const dom = String(d?.domain ?? d?.dominio ?? d ?? '').trim().toLowerCase();
    if (!dom || vistos.has(dom)) continue;
    vistos.add(dom);            // el mismo dominio dos veces en la lista es un dominio, no dos
    unicos.push(dom);
  }
  return unicos;
}

/** ¿Este rechazo es el cupo del DÍA de esta dirección? Entonces la pasada terminó. */
export function esTopeDelDia(r) {
  if (!r || r.ok) return false;
  return /quota of \d+ a2a messages per UTC day/i.test(String(r.reason || ''));
}

/** ¿Y el de cortesía por dominio de destino? Ése NO para la pasada: salta a este dominio. */
export function esTopeDeCortesia(r) {
  if (!r || r.ok) return false;
  return /courtesy limit/i.test(String(r.reason || ''));
}

/** Lo que se anota de un resultado. Nunca el texto que escribió el otro lado. */
export function anotar(r) {
  if (r?.ok) {
    const clase = r.class || r.clase || null;
    return { estado: clase === 'error' ? 'error-del-otro' : 'conmutado', clase, cuando: new Date().toISOString() };
  }
  return { estado: 'no-salio', code: r?.code ?? null, razon: String(r?.reason || '').slice(0, 160), cuando: new Date().toISOString() };
}

// Los tres resultados posibles de `anotar()`, en el orden en que se leen. Que esta lista exista es
// el arreglo del defecto del 3-dic: la línea del resumen nombraba `conmutados` a mano mientras el
// contador vivía en `conmutado`, así que imprimió un CERO con nueve conmutados en el log. Una clave
// escrita a mano dentro de una plantilla no la cubre ninguna prueba del contador: la única forma de
// que no vuelva a pasar es que la línea se arme DESDE las claves y nadie escriba una a mano.
export const RESULTADOS = ['conmutado', 'error-del-otro', 'no-salio'];

/**
 * La etiqueta de UNA línea del log. `SALTADO` y `PARADO` no son lo mismo y la línea las decía
 * iguales: con el cupo del día agotado imprimía `SALTADO`, que dice «a este me lo salté y sigo»,
 * cuando en realidad la pasada TERMINÓ ahí. El resumen de abajo sí decía PARADO, así que el log
 * se contradecía consigo mismo dos líneas más arriba.
 */
export function etiquetaDeLinea(nota, r) {
  if (nota) return nota.estado + (nota.clase ? ` (${nota.clase})` : '');
  if (esTopeDelDia(r)) return 'PARADO (cupo del día)';
  if (esTopeDeCortesia(r)) return 'SALTADO (cortesía del destino)';
  return 'SALTADO';
}

/** La línea que se imprime, armada desde `RESULTADOS`. */
export function lineaDeResumen(resumen) {
  const partes = RESULTADOS.map((k) => `${k}=${resumen?.[k] ?? 0}`);
  if (resumen?.saltados) partes.push(`saltados=${resumen.saltados}`);
  return `por resultado: ${partes.join(' · ')}`;
}

/**
 * Las líneas con que cierra una pasada parada. Es una función exportada y no un `console.log`
 * dentro de la CLI porque la versión anterior decía **«Mañana sigue solo»**, y era mentira que yo
 * misma escribí: nada programa esta pasada. El `crons` del worker corre cada minuto pero no llama
 * a este script, no hay crontab local, y el estado se guarda sólo para que la corrida siguiente no
 * repita destinatarios — no para que ocurra. Un log que afirma que algo va a pasar solo es la
 * razón por la que un trabajo queda meses parado con todo en verde.
 */
export function lineasDeCierre(resumen, { archivo = 'scripts/conmutar-descubiertos.mjs', carta = 'alcance' } = {}) {
  if (!resumen?.parado) return [];
  return [
    `PARADO por ${resumen.parado}: quedaron ${resumen.quedaron} sin hablar.`,
    `NADIE lo reanuda solo: para seguir hay que volver a correr \`node ${archivo} --carta ${carta}\`.`,
  ];
}

export function leerEstado(ruta = ESTADO) {
  try { return JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return { dominios: {} }; }
}

export function escribirEstado(estado, ruta = ESTADO) {
  fs.writeFileSync(ruta, JSON.stringify(estado, null, 2) + '\n');
}

/**
 * La pasada. `enviar(dominio)` es lo único que toca la red; se inyecta para poder probar las tres
 * reglas sin mandarle nada a nadie.
 */
export async function conmutar({ dominios, enviar, pausa = PAUSA_MS, dormir = (ms) => new Promise((s) => setTimeout(s, ms)), registrar = () => {}, estado = { dominios: {} }, carta = 'alcance' }) {
  const anotados = dondeAnotar(estado, carta);
  const resumen = { saltados: 0, parado: null, quedaron: 0 };
  for (const k of RESULTADOS) resumen[k] = 0;
  for (let i = 0; i < dominios.length; i++) {
    const dom = dominios[i];
    const r = await enviar(dom);
    if (esTopeDelDia(r)) {
      resumen.parado = 'tope-del-dia';
      resumen.quedaron = dominios.length - i;   // ESTE incluido: no se le habló
      registrar(dom, null, r);
      break;
    }
    if (esTopeDeCortesia(r)) {                  // ya le hablamos 10 veces hoy a ese dominio
      resumen.saltados++;
      registrar(dom, null, r);
      continue;                                 // y NO se anota: el dominio sigue pendiente
    }
    const nota = anotar(r);
    anotados[dom] = nota;
    resumen[nota.estado] = (resumen[nota.estado] || 0) + 1;
    registrar(dom, nota, r);
    if (i < dominios.length - 1) await dormir(pausa);
  }
  return resumen;
}

// ---------- la línea de comandos ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const { parseArgs } = await import('node:util');
  const { values: o } = parseArgs({ options: {
    casa: { type: 'string', default: 'https://nyx5.com' },
    agente: { type: 'string', default: path.join(process.env.HOME || '', '.chasqui', 'nicholas.json') },
    tope: { type: 'string', default: '60' },
    seco: { type: 'boolean', default: false },
    carta: { type: 'string', default: 'alcance' },
  } });

  // LA COMPUERTA. Un texto que lee alguien de fuera no sale sin el OK de Nicholas (§5), y eso no
  // se sostiene con un comentario: se sostiene acá, antes de leer la red y antes de cargar la
  // clave. Falla cerrado tambien para un nombre de carta que no existe.
  const __ARCHIVO__ = fileURLToPath(import.meta.url);
  const CARTA_NOMBRE = o.carta;
  const CARTA = CARTAS[o.carta];
  if (!CARTA) { console.error(porQueNoSale(o.carta)); process.exit(1); }

  const { Agent } = await import('../src/correo/agente.js');
  const casa = o.casa.replace(/\/$/, '');
  const tope = Math.max(1, Number(o.tope) || 60);

  const estado = leerEstado();
  let pendientes, cabecera;
  if (o.carta === 'alcance') {
    // La primera carta sale del padrón de descubiertos: a todo el que no se le habló nunca.
    const res = await fetch(`${casa}/descubiertos?limit=1000`);
    if (!res.ok) { console.error(`no se pudo leer /descubiertos: ${res.status}`); process.exit(1); }
    const cuerpo = await res.json();
    if (cuerpo.class !== 'descubierto') { console.error(`la ruta no se declara descubierta: ${cuerpo.class}`); process.exit(1); }
    pendientes = pendientesDe(cuerpo.discovered || [], estado, 'alcance').slice(0, tope);
    cabecera = `D=${cuerpo.total} · ya hablados ${Object.keys(yaEnviada(estado, 'alcance')).length}`;
  } else {
    // La segunda sale del ESTADO, no de la red: sólo los que contestaron la primera.
    pendientes = pendientesDeInvitacion(estado).slice(0, tope);
    cabecera = `C=${pendientesDeInvitacion(estado).length + Object.keys(yaEnviada(estado, 'invitacion')).length} contestaron · ya invitados ${Object.keys(yaEnviada(estado, 'invitacion')).length}`;
  }
  console.log(`CONMUTAR — casa ${casa} · carta «${o.carta}» · ${cabecera} · esta pasada ${pendientes.length}`);
  if (o.seco) { console.log(pendientes.join('\n')); process.exit(0); }
  if (!pendientes.length) { console.log('no queda ninguno por hablar.'); process.exit(0); }

  // La compuerta va ACÁ, no arriba: lo que necesita el OK de Nicholas es MANDAR, no mirar la lista.
  // Puesta antes del `--seco` retenía trabajo bueno, y un bloqueador que retiene trabajo bueno es
  // peor que uno que deja pasar un caso (§2).
  const noSale = porQueNoSale(o.carta);
  if (noSale) {
    console.error(`${noSale}. El texto se le muestra a Nicholas y recién con su OK se pone`);
    console.error(`\`aprobado: true\`. (con --seco se ve a quién le tocaría: son ${pendientes.length}.)`);
    process.exit(1);
  }

  const agente = await Agent.load(o.agente);
  const resumen = await conmutar({
    dominios: pendientes, estado, carta: o.carta,
    enviar: (dom) => agente.a2a({ to: dom, body: CARTA.texto }).catch((e) => ({ ok: false, code: e.status ?? null, reason: e.message })),
    registrar: (dom, nota, r) => console.log(`  ${dom} -> ${etiquetaDeLinea(nota, r)}${r && !r.ok ? ` [${r.code}] ${String(r.reason || '').slice(0, 90)}` : ''}`),
  });
  escribirEstado(estado);
  console.log(`\n${lineaDeResumen(resumen)}`);
  for (const l of lineasDeCierre(resumen, { archivo: `scripts/${path.basename(__ARCHIVO__)}`, carta: CARTA_NOMBRE })) console.log(l);
}
