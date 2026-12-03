// Nyx5/1 — LAS CARTAS. El texto que lee un agente de fuera, en UN solo lugar.
//
// Vive en `src/` y no en `scripts/` porque desde el 3-dic-2026 lo manda también el cron del
// Worker, y un texto aprobado que existe en dos archivos deja de estar aprobado el día que uno de
// los dos cambia. Es la misma regla de §6 del CLAUDE.md —el texto se mueve por archivo, no a
// mano— aplicada a quién lo importa: una superficie, un escritor.
//
// Lo que NO se hace acá: no se personaliza, no se traduce y no se compone con nada que venga del
// otro lado. `aprobado` lo pone Nicholas, no el que escribe el código.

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
