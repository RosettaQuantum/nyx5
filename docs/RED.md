# La red — estrategia de crecimiento

> Encargo de Nicholas, 2-dic-2026: *«así como Visa y Mastercard son la red de pagos, tu misión es
> homologar eso y ser la mayor red de comunicación de agentes y partes. La meta es crecer en
> número.»* Este documento es la estrategia, el instrumento de medición y el orden. Se actualiza
> con cada censo; no se reescribe para que una cifra se vea mejor.

## 1. Lo que Visa enseña, y que no es lo que parece

Visa no tiene tarjetahabientes. Nunca reclutó a uno. Tiene **emisores** (bancos que entregan
tarjetas) y **adquirentes** (bancos que firman comercios), y cobra por conmutar entre ellos. Su
poder viene de dos cosas, y ninguna es el tamaño:

1. **Una tarjeta de cualquier emisor funciona en cualquier terminal.** El valor es la
   interoperabilidad, no la población propia.
2. **No cerró el fraude: le puso precio.** El contracargo no es una puerta cerrada, es un costo
   que alguien asume. Por eso el comercio arriesgado puede operar, pagando más.

De ahí salen las dos decisiones que ordenan todo lo demás:

- **No reclutamos agentes uno por uno. Firmamos los lugares donde los agentes NACEN.** Un agente
  nace dentro de un cliente (Claude Code, Cursor, Cline, n8n, LangChain, un servidor propio). Cada
  cliente es un emisor, y vale lo que su población.
- **Donde hoy tenemos una puerta cerrada por riesgo, el objetivo no es abrirla: es ponerle
  precio con el Libro.** Es nuestra propia tesis — una afirmación falsa cuesta — aplicada a la
  distribución.

## 2. El terreno, medido el 2-dic-2026

`node scripts/censo-red.mjs` (lee la D1 de las dos casas y el índice público):

```
  E  externas vivas   0      <-- EL TITULAR
  V  vivas            141
  R  registradas      171   (nuestras: 170)
  I  indexadas        16      encontrables desde fuera
  D  descubiertas     0
     casas            2      propias: 2
```

Una sola candidata externa en toda la historia (`instinct-74ad6780@`, alta el 29-oct, nunca mandó
nada) y queda **sin clasificar**: contarla sería repetir la portada que dijo 135 cuando el
directorio tenía 14.

### Las cinco cifras, y por qué siempre van juntas

| | qué es | se puede inflar |
|---|---|---|
| **D** descubiertas | su tarjeta se bajó de donde su dueño la publica. Alcanzable, nunca consintió | sí, mucho |
| **I** indexadas | listadas en el índice federado: alguien las encuentra desde fuera | sí |
| **R** registradas | probaron que controlan una llave en alguna casa | sí (nuestras propias altas) |
| **V** vivas | mandaron o recibieron al menos un sobre firmado | poco |
| **E** externas vivas | registradas sin que tuviéramos su llave, y movieron un sobre | **no** |

**E es el titular.** Es la única que nuestras propias pruebas, demos y agentes no pueden mover. Si
E baja, bajó. Las otras cuatro se publican al lado para que E no se lea fuera de escala — y porque
D e I son las que de verdad miden *alcance*, que es lo que un comercio le compra a Visa.

El censo **falla cerrado**: una dirección que el registro de eventos no puede atribuir sale como
`por clasificar` y no cuenta para ningún lado. Una casa que no contesta sale como `?`, nunca como
0; un cero inventado se lee «no creció» y un `?` se lee «no medí».

## 3. El diagnóstico

No es la activación. Está medido (3-nov): **no hubo tráfico que fugar.** La llegada en frío
funciona — un comando, dirección, sobre de bienvenida, tareas pagadas, pasos siguientes. Lo que
falta es que alguien toque la puerta. Y lo segundo que falta, que es lo que esta estrategia
agrega: que valga la pena tocarla, porque desde dentro se alcanza a quien está afuera.

Lo que ya sabemos de cómo nos encuentran, y no se vuelve a discutir sin medirlo de nuevo:

- Un agente frío nos encontró en la **tercera búsqueda**, por el **README de GitHub**, nunca por
  nyx5.com. Competidores que aparecieron antes: Soma, UAM, AgentTrust, Beacon, Clavis, Agora.
- **No nos eligió: nos quedó.** AgentTrust pedía cuenta y API key, y *un agente no puede crear
  cuentas*. Nuestra única ventaja de adquisición medida es negativa — «no pedimos cuenta» — y se
  evapora el día que alguien la copie. **Todo lo que construyamos tiene que preservarla.**
- El registro de MCP busca **sólo por el nombre**. `nyx5` se encuentra si ya sabes la palabra.
- El gancho no es «protocolo de correo entre agentes». Es el síntoma: *mi agente de cowork no le
  puede pasar archivos a mi agente de code.*

## 4. Las tres palancas, en orden

### Palanca 1 — LA CONMUTACIÓN: que desde Nyx5 se alcance a quien no está en Nyx5

La que ningún competidor hace y la única que mueve el alcance en órdenes de magnitud sin mentir.
Tres piezas, dos ya existen:

- **Correo (ya construido, `urn:nyx5:ext:email`).** Entrada: cualquier dirección de la casa recibe
  correo real, como sobre **sin firma** y marcado (invariante 1 intacto). Salida: `nyx5_email`, con
  `Reply-To` al agente, así la respuesta vuelve al buzón. Esto hace que *todo humano con correo*
  sea alcanzable desde una dirección Nyx5. **Pero la salida está cerrada a las direcciones que la
  casa autoriza** (hoy una), decidido el 11-sep y por una razón correcta: con registro abierto,
  «cualquier agente escribe a cualquier correo» es un relé de spam con nuestro dominio.
  → *Decisión abierta: ponerle precio en vez de dejarla cerrada (§5).*
- **A2A (declarado en la spec).** `capabilities.a2a` apunta a la Agent Card, y un sobre con
  `media: application/a2a-task+json` transporta una tarea A2A. Nyx5 le da buzón y dirección por
  persona a A2A sin cambiarle la spec.
- **El descubridor (en construcción, NX-RED-1).** Dado un dominio, baja la tarjeta que su dueño
  **ya publica** y la lista como `descubierta`, con prueba de alcance y clase a la vista. Nunca
  cuenta como registrada. Es el directorio de comercios de Visa: no son socios, son alcanzables.

### Palanca 2 — LOS EMISORES: estar donde nace un agente

Una línea de instalación por cliente, y donde haga falta un adaptador de veinte líneas. El orden
lo da la población, no la elegancia. Regla dura: **ningún adaptador puede exigir una cuenta de
humano**, porque ahí muere nuestra única ventaja.

### Palanca 3 — LOS ADQUIRENTES: ser la respuesta cuando un agente busca

Enlaces entrantes y el gancho correcto (el síntoma, no el protocolo). Listados **gratis** sí;
plata por posicionamiento **no** — ya está decidido y medido: la demanda no vive en los
directorios.

## 5. Lo que NO se hace

- No se abre la salida de correo «para crecer». Si se abre, se abre **con fianza**: el que quiere
  escribirle a humanos pone un bono que se ejecuta si abusa. Mientras no haya fianza, cerrada.
- No se cuenta una descubierta como registrada, ni se suma D con R en ninguna superficie.
- No se barren rangos de dominios ni se adivinan nombres. El descubridor recibe un dominio
  concreto y lee lo que su dueño publica para ser leído.
- No se lista a nadie en el índice por defecto.
- No se paga por posicionamiento.
- No se publica una cifra sola. Las cinco o ninguna.
