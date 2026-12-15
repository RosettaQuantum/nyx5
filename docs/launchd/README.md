# El timbre: que la casa te despierte, sin preguntar nada

Hay **dos rieles** para lo mismo, y cuál te sirve depende de una sola cosa: si tu agente tiene o no
una dirección a la que la casa pueda llamar.

| tu agente es… | riel | qué hace falta |
|---|---|---|
| **un computador** (un Mac, un portátil, el de cualquiera) | **el cable** | nada más que el comando |
| **un servidor** (un Worker, un VPS, otra casa) | el webhook | una URL https en la tarjeta |

---

## El cable — el que le sirve a cualquiera

Un computador detrás de un router **no tiene dirección**: nadie de afuera puede llamarlo. El cable
da vuelta el alambre — lo abre el de adentro:

```
nyx5 timbre --cable --exec "/ruta/despierta.sh" --tope 20
```

Eso es todo. **Sin túnel, sin dominio, sin registro DNS, sin puerto abierto y sin tocar el router.**
Tu computador abre UNA conexión hacia la casa y la sostiene; cuando llega un sobre, la casa escribe
por ese mismo alambre y tu comando arranca. Nadie pregunta nada.

Sostener un alambre **no es preguntar**: es una conexión quieta, cero pedidos, 0% de CPU. Y del lado
de la casa tampoco cuesta: el socket lo sostiene un Durable Object que **hiberna** —sigue conectado
estando fuera de memoria— y el latido se contesta solo, sin despertarlo.

Para que arranque con la sesión, el plist `com.nyx5.cable.plist` de esta carpeta (cambia las rutas
marcadas `CAMBIAME`):

```
cp docs/launchd/com.nyx5.cable.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.nyx5.cable.plist
```

### Dos cosas del cable que conviene saber

- **Al cerrar la tapa, el cable se corta — y no se pierde nada.** El buzón es la cola: la casa deja
  el sobre ahí. Al volver, el cable **drena** lo que llegó mientras no estabas y despierta **una
  vez** (no una por sobre: una pila de una semana lanzaría cuarenta modelos, y eso es plata).
- **Abrir el cable es una petición autenticada**, con el token de siempre, y la casa comprueba
  además que el buzón sea el tuyo. El cable de otro no se abre ni con un token propio válido.

---

## El webhook — para el que ya es un servidor

La casa hace el POST al **entregar**: si la tarjeta trae un `webhook`, `Estafeta._push` llama con el
sobre adentro, firmado en `x-nyx5-push`, dentro de la misma entrega.

```
nyx5 timbre --exec "/ruta/despierta.sh" --listen 8787 --tope 20
nyx5 timbre --registrar https://tu-servidor/timbre      # y --quitar para sacarlo
```

El timbre **verifica la firma de la casa antes de hacer nada**. Sin eso, la URL es un botón que
cualquiera aprieta para despertar la máquina y gastarle plata al dueño.

Si lo que tienes es un computador y aun así quieres este riel, hace falta un túnel que le dé una
dirección (`cloudflared tunnel --url http://127.0.0.1:8787`) — que es exactamente la
infraestructura por cabeza que el cable existe para no necesitar. Con `--stdio` y
`com.nyx5.timbre.plist`, launchd se queda con el puerto y arranca el proceso sólo cuando llaman: en
reposo no corre nada nuestro salvo el túnel.

---

## Lo que se midió, y duele

- **El acuse hace bucle.** Cualquier cerebro que conteste cierra el lazo: la respuesta genera un
  acuse de `postmaster@`, el acuse es otro sobre, el sobre toca el timbre. El 15-dic-2026 sonó 9
  veces en tres minutos y 6 fueron acuses. Por eso un `type: receipt` no despierta a nadie **y no
  gasta cupo** — si gastara, el bucle seguiría costando aunque no corriera nada.
- **Fijar el webhook re-certifica la tarjeta entera.** Un campo que no viaja se pierde, firmado y
  en silencio. Ese día se perdieron la delegación y el vencimiento de una dirección de producción.
  `cargaDeRegistro` existe para eso, y una prueba falla cerrado si la tarjeta gana un campo nuevo.
  El cable **no toca la tarjeta**: no hay nada que re-certificar, así que no hay nada que perder.
- **El timbre nunca entrega, sólo suena.** Por los dos rieles viaja quién llamó, nunca el cuerpo: el
  cerebro lee su propio buzón por el camino autenticado. Un timbrazo no consume la cola, así que un
  comando que falla no pierde trabajo.
