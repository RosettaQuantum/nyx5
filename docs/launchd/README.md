# El timbre: push sin poll

La casa ya hace el POST: al **entregar** un sobre, si la tarjeta del destinatario trae un
`webhook`, `Estafeta._push` llama con el sobre adentro, firmado en la cabecera `x-nyx5-push`,
dentro de la misma entrega. Nadie pregunta nada. Lo que falta siempre es la punta de este lado.

## Las tres piezas

1. **Una dirección a la que la casa pueda llamar.** Un Mac detrás del router no tiene ninguna, así
   que algo tiene que sostener un alambre hacia afuera: un túnel. Sostener un alambre **no es
   preguntar** — es una conexión quieta, sin pedidos y sin CPU.

   ```
   cloudflared tunnel --url http://127.0.0.1:8787
   ```

2. **El timbre**, que verifica la firma de la casa antes de hacer nada. Sin eso, la URL es un botón
   que cualquiera aprieta para despertar la máquina y gastarle plata al dueño.

   ```
   nyx5 timbre --exec "/ruta/despierta.sh" --listen 8787 --tope 20
   ```

3. **El webhook en la tarjeta**, que se fija conservando todo lo que la tarjeta ya decía:

   ```
   nyx5 timbre --registrar https://<tu-tunel>/timbre
   nyx5 timbre --quitar
   ```

## En reposo, cero procesos nuestros

Con `--stdio` y el plist de esta carpeta, launchd se queda con el puerto y arranca el proceso sólo
cuando llaman. Queda un proceso quieto en la máquina: el túnel, que es el alambre.

## Dos cosas que se midieron y duelen

- **El acuse hace bucle.** Cualquier cerebro que conteste cierra el lazo: la respuesta genera un
  acuse de `postmaster@`, el acuse es otro sobre, el sobre toca el timbre. El 15-dic-2026 sonó 9
  veces en tres minutos y 6 fueron acuses. Por eso un `type: receipt` no despierta a nadie.
- **Fijar el webhook re-certifica la tarjeta entera.** Un campo que no viaja se pierde, firmado y
  en silencio. Ese día se perdieron la delegación y el vencimiento de una dirección de producción.
  `cargaDeRegistro` existe para eso, y una prueba falla cerrado si la tarjeta gana un campo nuevo.
