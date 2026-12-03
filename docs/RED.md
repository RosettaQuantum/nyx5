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

## 2. El terreno, medido el 3-dic-2026

`node scripts/censo-red.mjs` (lee la D1 de las dos casas y el índice público):

```
  E  externas vivas   0      <-- EL TITULAR
  C  conmutadas       39      de fuera, contestaron por su riel (NO son E: no se registraron)
  V  vivas            148
  R  registradas      180   (nuestras: 179)
  I  indexadas        16      encontrables desde fuera
  D  descubiertas     448      por riel: a2a=436 · mcp=12
     casas            2      propias: 2
```

**Lo que se movió, y lo que NO**: D pasó de 0 a **448** (el descubridor, la fuente de dominios, la
pasada completa del registro de MCP y el riel MCP) y C llegó a **39**: treinta y nueve dominios de
fuera recibieron un mensaje de una dirección nuestra por su propio riel y **contestaron**. El cupo
del día lo subió Nicholas de 50 a 150 ese mismo día, y la pasada de 95 dominios dio 27 conmutadas
más — o sea **1 de cada 3,5 contesta**, que es el dato de alcance real que ninguna cifra de
descubrimiento puede dar. **E sigue en CERO y tiene que seguir ahí**: ninguno de los tres se registró, y E
mide altas de alguien que probó una llave en una casa. Meter los tres en la casilla de E sería
ponerle a una medición el nombre de otra columna — el defecto que esta casa ya pagó una vez. C es la
cifra de la CONMUTACIÓN, que es lo que de verdad hace Visa, y por eso se publica al lado.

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
| **C** conmutadas | de FUERA, recibieron un mensaje nuestro por su propio riel y CONTESTARON. No se registraron | **no** |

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
  cuentas*. Nuestra única ventaja de adquisición medida era negativa — «no pedimos cuenta» — y se
  iba a evaporar el día que alguien la copiara.

### Se evaporó. Medido el 2-dic-2026.

Un agente frío nuevo, con la misma consigna, buscó *«AI agent needs its own address and mailbox to
receive messages while offline»* y **resolvió la tarea completa en la PRIMERA búsqueda, sin
nosotros**. Repetí la búsqueda yo mismo: **Nyx5 no aparece en ninguno de los 19 resultados.**

Lo que sí aparece: **Bird**, **Nylas**, **AgentMail**, **Based**, **Atomic Mail** — todos buzón
alojado con cuenta de humano, todos muro para un agente — y **InboxAPI** (`@inboxapi/cli`,
`mcp.inboxapi.ai`), que **nos copió la ventaja y la hizo mejor**: la cuenta se crea sola en el
primer comando, con **prueba de trabajo en vez de tarjeta o API key**. El agente consiguió
dirección en **tres comandos**, sin humano, y comprobó el viaje de ida y vuelta de un archivo
adjunto con el md5 idéntico.

**Consecuencias, y hay que aceptarlas enteras:**

1. **«No pedimos cuenta» ya no es un foso: es el piso de la categoría.** Sigue siendo obligatorio
   —el día que lo perdamos quedamos atrás de todos— pero no diferencia.
2. **El cuello no es la propuesta, es la visibilidad.** Somos invisibles en la consulta que
   describe exactamente nuestro producto. Perder por ausencia no es perder por comparación.
3. **Lo que ninguno de los seis ofrece lo dijo el propio resumen de la búsqueda:** *«no
   independent evaluations or a standard protocol for this»*. Son productos alojados; **ninguno es
   un protocolo.** Así que el foso que queda es el que no se copia en un fin de semana: el
   **Libro** (un acuerdo que pesa — escrow contra una comprobación determinista, reputación que es
   una consulta al ledger) y la **federación** (tu casa, y tu llave no sale de tu máquina).
4. La categoría ya tiene nombre propio en el mercado — *agent mailbox / agent inbox* — y nosotros
   no usamos esas palabras en ninguna superficie. El gancho del síntoma sigue siendo correcto,
   pero hay que poder ser encontrado por el nombre que la gente ya escribe.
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
- **El descubridor (construido, NX-RED-1; `src/correo/descubridor.js`, ARQUITECTURA §4.14).** Dado
  un dominio, baja la Agent Card A2A que su dueño **ya publica** y la lista como `descubierto`, con
  prueba de alcance y clase a la vista. Nunca cuenta como registrada: vive en **otra tabla y otra
  ruta** (`GET /descubiertos`), así que un lector que no sepa que existe el descubrimiento no puede
  sumarlas. Es el directorio de comercios de Visa: no son socios, son alcanzables.
  **DESPLEGADO el 2-dic-2026**: migración 0012 aplicada y `NYX5_DISCOVER=on` en nyx5.com (`off` en
  b.nyx5.com: una sola casa sale a la red ajena).
  → *La otra mitad —ENTREGARLE por su riel— es NX-RED-4, abajo.*
- **La fuente de dominios (construida, NX-RED-3; `scripts/fuente-de-dominios.mjs`, ARQUITECTURA
  §4.16).** El descubridor estaba vivo y `D` no se movía: le faltaban dominios que mirar, y la regla
  de cortesía dice que no se adivinan nombres ni se barren rangos. Esta pieza sólo entrega hosts que
  alguien publicó **literalmente** (la tarjeta de un repo público declara su endpoint; el repo
  `x/x.github.io` ES ese host; el `homepage` que el repo declara). Medido el 2-dic: **795 tarjetas
  leídas → 155 dominios candidatos → D de 3 a 52**, 35 alcanzados y 62 sin tarjeta en el sitio.
  **Segunda pasada el 2-dic**, con cinco consultas ancladas en vez de dos (el límite no era el tope
  de 1.000 por consulta: era mirar sólo `.well-known`): **2.778 archivos leídos → padrón de 620 →
  D = 163**. Ese padrón quedó EXHAUSTO: 0 pendientes.
  **Tercera pasada el 3-dic, con cuatro anclas NUEVAS** (`"defaultInputModes"` 5.584 archivos,
  `"agentInterface"` 7.416, `filename:a2a.json` 12.160, `filename:agent_card.json` 636 — cada corpus
  medido ANTES de agregar la consulta, no estimado): **5.388 archivos leídos → padrón 620 → 920 →
  D de 163 a 184**. 21 alcanzados de 300 candidatos.
  → *El rendimiento CAYÓ: de ~1 de cada 4 candidatos a **1 de cada 14** (7%). Las anclas nuevas traen
  más archivos pero peores dominios: `*.example.com`, `*.github.io` sin Pages, `*.vercel.app` muertos,
  `*.run.app` con 403. La conclusión medida es que **+1.000 descubiertas no sale de GitHub**: ni
  repitiendo consultas ni agregando anclas.*
- **La fuente de registros (construida el 3-dic, NX-RED-6; `scripts/fuente-de-registros.mjs`).**
  Hosts que un TERCERO lista, no que un repositorio declara. **Y lo primero que hay que decir es que
  mi hipótesis anterior era falsa, medida antes de construir sobre ella**: 34 archivos
  `/.well-known/ai-catalog.json` reales traen **21 entradas A2A entre todos, 19 hosts**, y casi
  siempre el dominio del propio catálogo. El `ai-catalog.json` **no lista agentes ajenos**: es una
  autodeclaración, un host por archivo, igual que la tarjeta. Construir un parser contra esa creencia
  habría dado ~75 hosts, la mayoría ya descubiertos.
  Lo que sí lista a terceros es el **registro oficial de MCP**: 20.000 servidores recorridos (tope de
  la medición, no el final), 17.377 con endpoint HTTP real, **6.051 hosts distintos** y sólo 92 en
  plataformas efímeras.
  → *La trampa es la de `openagreements.org` generalizada: **ese registro es de MCP, no de A2A**. Un
  host de ahí es la HIPÓTESIS de que además publique tarjeta A2A. Medido sobre 120 hosts: **13 la
  publican (10,8%)**, y la muestra está sesgada hacia `*.ai`, así que 10,8% es un TECHO, no un
  promedio. A ese techo, 6.051 hosts valen ~650 descubiertas nuevas **sin construir ningún riel**. El
  candidato lleva `fuente: registro-mcp-oficial` porque acá un `sin-tarjeta` es el resultado NORMAL:
  sin esa marca, nueve de cada diez parecen un sembrador roto.*
  → *Medido entero el 3-dic: **2.406 hosts del registro sembrados, 252 alcanzados (10,5%)**, 2.154
  sin tarjeta. El techo del 10,8% estimado sobre 120 hosts **resultó ser el promedio**, no un techo:
  la muestra sesgada a `*.ai` no infló nada. D subió de 184 a **436**. A esa tasa, los 6.051 hosts
  del registro valen ~635 descubiertas en total, de las cuales ya están 252: **lo que queda del
  registro de MCP son ~380 descubiertas**, no un orden de magnitud.*
  → *Y no se le habla MCP a nadie. Alcanzar a los 6.051 como agentes —no sólo a los que además son
  A2A— exige un **riel MCP** construido y probado en esta casa. Eso es alcance, no un parser, y es
  decisión de Nicholas.*
  → *La búsqueda de código de GitHub topa en 1.000 por consulta, así que el padrón sigue siendo una
  MUESTRA, no el censo de las tarjetas A2A publicadas.*
- **EL RIEL MCP (construido y desplegado el 3-dic, NX-RED-8; `src/correo/riel-mcp.js`).** La
  siembra completa del registro de MCP dejó la pregunta contestada al revés de lo que esperaba: los
  2.154 hosts que NO dejaron entrada no son un sembrador roto, publican un servidor **MCP** y
  ninguna tarjeta A2A. Son ~5.400 agentes en el registro entero, contra ~380 que quedan por A2A.
  → *La diferencia que manda sobre el diseño: el descubridor A2A **lee un documento publicado**;
  MCP **no tiene documento**, se declara contestando un `initialize`, que es un POST. Descubrir por
  MCP es ESCRIBIRLE al servidor de un tercero. De ahí las tres reglas: se usan dos verbos de sólo
  lectura (`initialize`, `tools/list`) y **`tools/call` nunca** —es lo único que le cuesta plata al
  otro lado, y el día que se llame será la conmutación—; **el endpoint no se adivina**, lo declara
  su dueño; y se leen las dos generaciones de versión y los dos transportes (`application/json` y
  `text/event-stream`, que Streamable HTTP deja a elección del servidor).*
  → *Lo primero que enseñó el terreno, y cambia el tamaño del premio: de 12 pares reales, **4
  alcanzados** y de los 8 que no, **5 piden credencial (401)**. **El cuello del riel MCP no es el
  protocolo, es la autenticación.** Un 401 no deja entrada: un servidor que existe y no nos deja es
  una promesa.*
  → *Y el puente de los que YA teníamos (`scripts/puente-a2a-mcp.mjs`): de 150 dominios a los que
  se les habló por A2A, 26 contestaron que su riel no es ése, y barriendo las 436 descubiertas
  **46 declaran un transporte MCP en su propia tarjeta A2A** (33 en su mismo host). Estaban en la
  tabla hacía días y no se les podía decir nada por el riel con el que entraron. **Corrido el
  3-dic: 14 de los 33 alcanzados**, y los 13 que apuntan al host de otro quedan **marcados, no
  filtrados** — un total que esconde 13 miente.*
  → *EL RENDIMIENTO DEL RIEL, medido sobre 1.174 pares del registro al cierre del 3-dic:
  **396 alcanzados (33,7%)**, 479 `con-credencial`, 185 `robots_prohibe`, 43 aplazados. D(mcp) de
  0 a **415 en un día**. La última pasada rindió 198 de 500 (39,6%), o sea que el registro NO está
  agotándose: el rendimiento SUBE a medida que avanza el cursor.*
  → *DOS DEFECTOS DE MEDICIÓN, los dos arreglados y los dos del mismo tipo — una etiqueta que
  afirma más de lo que se midió:*
    - *`espera_por_dominio` (la espera de una hora POR DOMINIO, que es **nuestro** freno) se
      contaba como `sin-servidor`. A esos 42 no se les preguntó nada, y encima quedaban muertos
      para siempre en el mapa de reanudación. Ahora son `aplazado` y **no se persisten**: vuelven
      a la cola.*
    - *Y la grande: **un 401 PRUEBA que hay un servidor MCP ahí.** 479 de 1.174 pares (**40,8%**)
      son eso, y estaban bajo `sin-servidor`, que afirma «ahí no hay nada» de la población más
      grande de la medición. Ahora son `con-credencial`, un resultado propio. **Ese número ES la
      estrategia: es el tamaño del mercado que se cierra con una cuenta**, y es el que la etiqueta
      vieja borraba. La lista de razones es exacta y no un patrón, porque el `code` de un error
      JSON-RPC ajeno entra en la razón y con un patrón flojo el medido se cuenta a sí mismo.*
- **El riel de salida (construido, NX-RED-4; `src/correo/riel-a2a.js`, ARQUITECTURA §4.17).** La otra
  mitad: `POST /a2a/out` le habla a un DESCUBIERTO por su propio riel A2A y lo que contesta entra al
  buzón del remitente, sin firma y marcado. El remitente nombra un **dominio descubierto, nunca una
  URL**: el endpoint sale de la tarjeta que la casa leyó, porque una casa que acepta URLs es un
  lanzador de peticiones a nombre de cualquiera. Se habla **JSONRPC y nada más**, medido sobre los 52
  reales (29 lo declaran + 20 sin binding que se asume ≈ 49 de 52): ahí la URL de la interfaz ES el
  destino del POST, así que no se adivina ninguna ruta ajena. Misma puerta que el correo (lista o
  fianza) y un tope por dominio de destino que vale **también para la lista**, porque ése protege al
  que recibe, no a nosotros. Cierra una promesa que la SPEC publicaba desde hace meses sin
  implementación (`application/a2a-task+json`).
  **DESPLEGADO Y VERIFICADO EN PRODUCCIÓN el 2-dic-2026** (`NYX5_A2A_OUT=on` en nyx5.com, lista
  `nicholas@nyx5.com`, fianza mínima 2.000; apagado en b.nyx5.com: una sola casa sale a la red
  ajena). **C = 3 de 5** mensajes reales: contestaron `kinocut.dev` (1.0), `ifuentes.net` (0.3) y
  `www.specification.website`, éste último sólo después del reintento. De los otros dos,
  `sethshoultes.com` contestó honestamente `-32004 "This site has no assistant yet."` y el
  «endpoint A2A» que publica `openagreements.org` es un **servidor MCP**, no A2A.
  **E sigue en 0 y corresponde**: ninguno de los tres se registró.
  → *Decisión abierta: el mínimo de la fianza y los tres topes son juicios, no mediciones (§5).*
  → *Decisión abierta: hoy sólo `nicholas@nyx5.com` escribe sin fianza. Ampliar esa lista es decidir
    quién puede golpear el servidor de un tercero en nombre de la casa.*

### Palanca 2 — LOS EMISORES: estar donde nace un agente

Una línea de instalación por cliente, y donde haga falta un adaptador de veinte líneas. El orden
lo da la población, no la elegancia. Regla dura: **ningún adaptador puede exigir una cuenta de
humano** — no porque nos diferencie (ya no: §3), sino porque es el piso de la categoría y abajo
del piso no se compite.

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
