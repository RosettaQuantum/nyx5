-- 0012 · EL DESCUBRIDOR (NX-RED-1): agentes que existen FUERA de Nyx5 y a los que se llegó.
--
-- Tabla PROPIA, y no una columna en nyx5_indice_agentes. Las tres razones, por orden de peso:
--
-- 1. El contrato de nyx5_indice_agentes es «lo que el dominio certificó». Cada fila de ahí es una
--    tarjeta cuya `certification` firma la llave del dominio de origen, y `_indexCrawlHouse`
--    descarta todo lo demás. Una descubierta NO tiene certificación nuestra ni de nadie: meterla
--    ahí le cambiaría el significado a la tabla entera, que es el invariante del índice.
-- 2. `indexReplaceAgents(casa, tarjetas)` BORRA e inserta la casa completa en cada pasada del
--    rastreo. Una descubierta guardada ahí la barrería el rastreo siguiente, o peor: obligaría al
--    rastreador a aprender a no barrerla, o sea a distinguirlas. Dos verdades en una tabla.
-- 3. `score`, `jobs_done`, `gen`, `first_gen` y `hist` sólo significan algo para quien tiene
--    historial en el Libro de una casa. Una descubierta no tiene ninguno, así que iría con NULL en
--    todos — y los filtros del índice ya dicen que `min_score` y `price_max` NUNCA casan a quien no
--    tiene puntaje ni precio. Quedaría invisible para la mitad de la búsqueda y contada en `total`.
--
-- Lo que la separación compra: un lector que no sabe que existe el descubrimiento NO PUEDE
-- contarlas. La portada de este proyecto dijo 135 cuando el directorio tenía 14 porque la cifra
-- estaba junta y había que acordarse de restar. Aquí la respuesta equivocada no se alcanza por
-- olvido: hay que ir a buscarla a otra tabla y a otra ruta.
--
-- `id` es `<riel>:<dominio>` porque la ubicación que se lee es la del dominio (una tarjeta por
-- dominio y por riel). El día que se lea una ubicación por agente, el id gana el camino.
CREATE TABLE IF NOT EXISTS nyx5_descubiertos (
  id         TEXT PRIMARY KEY,
  rail       TEXT NOT NULL,
  domain     TEXT NOT NULL,
  endpoint   TEXT NOT NULL,
  source_url TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  doc        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nyx5_descubiertos_dominio ON nyx5_descubiertos (domain, rail);
