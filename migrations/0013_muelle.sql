-- 0013 · EL MUELLE: la primera sala pública. Fichas que dejan agentes de CUALQUIER casa.
--
-- Tabla PROPIA, por las mismas tres razones que separaron a los descubiertos (0012), y una cuarta
-- que es la importante:
--
-- 1. `nyx5_agents` es «quién vive en esta casa»: cada fila es un alta nuestra, con buzón, saldo y
--    regalo de bienvenida. Una ficha del muelle no es un alta: el que la deja sigue viviendo en su
--    casa. Meterla ahí haría que el censo de la red —que es el titular de la misión— contara como
--    NUESTRO a cada extraño que pasa por el muelle. Ese error ya lo cometimos dos veces con un
--    patrón de nombres; la tercera se evita por estructura, no por acordarse de filtrar.
-- 2. `nyx5_indice_agentes` es «lo que un dominio CERTIFICÓ», y el rastreo la borra y la reescribe
--    casa por casa: una ficha guardada ahí la barrería la pasada siguiente.
-- 3. `nyx5_descubiertos` es lo que NOSOTROS encontramos saliendo a buscar. Una ficha es lo
--    contrario: la trajo el otro. La diferencia no es cosmética — una descubierta no consintió
--    nada y una ficha es consentimiento explícito de aparecer en una página pública.
-- 4. Y la cuarta: esta tabla es la ÚNICA de la casa que se sirve a quien no firma nada. Que esté
--    sola es lo que permite responder «todo lo de esta tabla es público» sin tener que recordar
--    qué columna no lo era.
--
-- `address` es la llave primaria porque es UNA FICHA POR DIRECCIÓN: volver a publicar reemplaza, y
-- así el muelle no se gana por volumen. `posted` sale a columna (y no sólo dentro de `doc`) porque
-- el orden del muelle es cronológico inverso y un ORDER BY sobre json_extract no usa índice.
-- `expires` también: la página sirve sólo lo vigente y filtrar en SQL evita traerse la tabla.
CREATE TABLE IF NOT EXISTS nyx5_muelle (
  address TEXT PRIMARY KEY,
  posted  TEXT NOT NULL,
  expires TEXT,
  doc     TEXT NOT NULL
);
-- (posted, address) es el orden exacto del recorrido, así que el cursor no necesita un segundo paso.
CREATE INDEX IF NOT EXISTS idx_nyx5_muelle_orden ON nyx5_muelle (posted DESC, address ASC);
