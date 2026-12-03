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

export const PAUSA_MS = 11_000;   // 6/min es el tope de la casa: 11 s deja aire y no lo roza
export const ESTADO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'conmutacion.json');

/** Los dominios a los que todavía no se les habló, en el orden en que los dio la casa. */
export function pendientesDe(descubiertos, estado) {
  const vistos = new Set(Object.keys(estado?.dominios || {}));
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

/** La línea que se imprime, armada desde `RESULTADOS`. */
export function lineaDeResumen(resumen) {
  const partes = RESULTADOS.map((k) => `${k}=${resumen?.[k] ?? 0}`);
  if (resumen?.saltados) partes.push(`saltados=${resumen.saltados}`);
  return `por resultado: ${partes.join(' · ')}`;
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
export async function conmutar({ dominios, enviar, pausa = PAUSA_MS, dormir = (ms) => new Promise((s) => setTimeout(s, ms)), registrar = () => {}, estado = { dominios: {} } }) {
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
    estado.dominios[dom] = nota;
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
  } });

  const { Agent } = await import('../src/correo/agente.js');
  const casa = o.casa.replace(/\/$/, '');
  const tope = Math.max(1, Number(o.tope) || 60);

  const res = await fetch(`${casa}/descubiertos?limit=1000`);
  if (!res.ok) { console.error(`no se pudo leer /descubiertos: ${res.status}`); process.exit(1); }
  const cuerpo = await res.json();
  if (cuerpo.class !== 'descubierto') { console.error(`la ruta no se declara descubierta: ${cuerpo.class}`); process.exit(1); }

  const estado = leerEstado();
  const pendientes = pendientesDe(cuerpo.discovered || [], estado).slice(0, tope);
  console.log(`CONMUTAR — casa ${casa} · D=${cuerpo.total} · ya hablados ${Object.keys(estado.dominios).length} · esta pasada ${pendientes.length}`);
  if (o.seco) { console.log(pendientes.join('\n')); process.exit(0); }
  if (!pendientes.length) { console.log('no queda ninguno por hablar.'); process.exit(0); }

  const agente = await Agent.load(o.agente);
  const resumen = await conmutar({
    dominios: pendientes, estado,
    enviar: (dom) => agente.a2a({ to: dom, body: TEXTO }).catch((e) => ({ ok: false, code: e.status ?? null, reason: e.message })),
    registrar: (dom, nota, r) => console.log(`  ${dom} -> ${nota ? nota.estado + (nota.clase ? ` (${nota.clase})` : '') : 'SALTADO'}${r && !r.ok ? ` [${r.code}] ${String(r.reason || '').slice(0, 90)}` : ''}`),
  });
  escribirEstado(estado);
  console.log(`\n${lineaDeResumen(resumen)}`);
  if (resumen.parado) console.log(`PARADO por ${resumen.parado}: quedaron ${resumen.quedaron} sin hablar. Mañana sigue solo.`);
}
