# Base de datos propuesta de SinFiltro

**13 tablas: PostgreSQL + PostGIS.** Registro abierto con cualquier correo válido. Sin universidad, campus ni mascotas. Flujo: cuenta y perfil → mapa → inscripción y chat → PIN compartido del evento → álbumes y consulta de recuerdos por distancia.

Estado: registro, login con roles, perfil y flujo básico de actividades implementados. Un usuario publica, consulta detalles, edita o cancela lo que organiza y se une o retira de actividades ajenas. El administrador conserva su CRUD independiente. PIN y chat están implementados; los álbumes tienen privacidad y activación, con galería de fotos y almacenamiento privado local. El único archivo SQL es [schema.sql](schema.sql): ejecutarlo completo una sola vez en Query Tool de pgAdmin, sobre una **base nueva y vacía** con PostGIS disponible. Crea las 13 tablas, sus índices y triggers, sin datos precargados. No contiene `ALTER TABLE`: las tablas se crean en orden de dependencia y la única relación circular (la actividad exige que su organizador tenga fila de participante) se valida con un trigger de restricción diferido al final de la transacción.

`users.role` admite `user` y `admin`, con `user` por defecto. El registro público siempre crea usuarios normales; la promoción a administrador se hace desde el servidor con `npm run set-admin -- correo@ejemplo.com`. La API devuelve rol y perfil, y comprueba el rol actual al autorizar. El perfil guarda nombre y biografía. `avatar_storage_key` permanece reservado para una futura subida de fotos. El rol global de administrador es distinto del organizador de un evento.

## 1. Lugar y actividad

Se elimina `places`: ahora el producto necesita saber **dónde ocurrió cada evento**, sin administrar un directorio de locales, propietarios, horarios o reservas. Cada fila de `activities` conserva su propio lugar:

| Campo | Ejemplo |
| --- | --- |
| `title` | Vóley del sábado |
| `location_name` | Parque Central — Cancha 2 |
| `location` | Punto PostGIS con longitud/latitud |
| `starts_at`, `ends_at`, `time_zone` | Horario del encuentro y zona de presentación |

“Vóley del sábado” y “Vóley del domingo” son dos actividades aunque repitan lugar y coordenadas. Cada una tiene participantes, PIN y álbum propios. Buscar por distancia utiliza **la posición del evento**, no la ubicación actual de su organizador ni la de cada foto.

El backend permitirá editar lugar/horario antes del inicio y los congelará al comenzar para conservar la ubicación histórica. Correcciones posteriores requerirían un proceso explícito. Si más adelante se crea un directorio de locales, puede añadirse un `place_id` opcional manteniendo esta copia histórica en el evento.

## 2. Tablas y claves

Identificadores BIGINT identity salvo los códigos de asistencia (UUID) y tablas con clave compuesta. La API conserva BIGINT como texto.

| Tabla | PK | Contenido y relaciones |
| --- | --- | --- |
| `users` | `id` | Email único, hash de contraseña, nombre, biografía, rol (`user/admin`), avatar y estado. Sin restricción de dominio académico. |
| `user_locations` | `user_id` | 0..1 última posición por usuario, precisión, expiración y consentimiento para futuro radar. |
| `activities` | `id` | FK organizador, nombre breve del lugar y coordenadas, fechas, precio, cupo, estado y borrado lógico. |
| `activity_participants` | `(activity_id, user_id)` | Inscripción, presentación, última lectura del chat, validación/revocación de asistencia y límites de intentos PIN. |
| `activity_checkin_codes` | `id` UUID | FK actividad y emisor; HMAC del PIN compartido, vigencia y revocación. Conserva generaciones anteriores. |
| `activity_images` | `id` | FK actividad y autor; hasta 5 imágenes públicas de presentación con miniatura; `position` 0 = principal. |
| `organizer_reviews` | `(activity_id, reviewer_id)` | Valoración 0–5 y comentario opcional de un asistente al organizador. |
| `activity_messages` | `id` | FK compuesta a participante del evento; texto y un adjunto opcional. |
| `albums` | `id` | FK actividad UNIQUE: máximo un álbum por evento; creador, título, visibilidad y borrado lógico. |
| `album_photos` | `id` | FK álbum y autor; clave de archivo, descripción y borrado lógico. Hereda visibilidad del álbum. |
| `album_links` | `id` | FK álbum y creador; hash del token largo para QR, vencimiento y revocación. |
| `user_sessions` | `id` | FK usuario; hash de token de sesión, vencimiento y revocación. |
| `password_reset_tokens` | `id` | FK usuario; hash del token de recuperación, vencimiento y uso único. |

Una inscripción por persona/evento evita duplicados. El organizador también tiene una fila técnica: crear ambas filas en la misma transacción, como exige el trigger de restricción diferido. Esa fila no consume cupo ni permite que el organizador se inscriba otra vez. El rol organizador se obtiene de `activities.organizer_id`.

## 3. Relaciones

```mermaid
erDiagram
    users ||--o| user_locations : ultima_posicion
    users ||--o{ activities : organiza
    activities ||--o{ activity_images : presenta
    activities ||--o{ organizer_reviews : valora
    users ||--o{ organizer_reviews : escribe
    activities ||--|{ activity_participants : inscripciones
    users ||--o{ activity_participants : participa
    activities ||--o{ activity_checkin_codes : genera
    users ||--o{ activity_checkin_codes : emite
    activity_checkin_codes o|--o{ activity_participants : valida
    activity_participants ||--o{ activity_messages : escribe
    activities ||--o| albums : recuerda
    users ||--o{ albums : crea
    albums ||--o{ album_photos : contiene
    users ||--o{ album_photos : sube
    albums ||--o{ album_links : comparte
    users ||--o{ album_links : genera
    users ||--o{ user_sessions : inicia
    users ||--o{ password_reset_tokens : recupera
```

La FK `(activity_id, attendance_code_id)` impide usar un código de otro evento. Cada participante conserva la generación que validó; muchos pueden validar el mismo código. Vencer o rotar un PIN no elimina asistencias anteriores.

## 4. PIN compartido del evento

Flujo elegido: **el organizador muestra el PIN; cada participante lo ingresa en su cuenta**.

Implementado en el bloque 4: ventana de 15 minutos antes hasta el fin, PIN de 15 minutos, bloqueo de 15 minutos tras cinco fallos. La lista individual está disponible para el organizador; los inscritos consultan su propia validación y los totales. El organizador se excluye de los contadores y puede confirmar su asistencia ingresando el PIN vigente. El chat sigue siendo independiente. El detalle ya devuelve los permisos y la activación del álbum; la galería y los endpoints de archivos están implementados.

1. El organizador habilita la validación. El backend comprueba identidad/rol, evento publicado y no eliminado, y ventana de asistencia. Propuesta inicial: desde 15 minutos antes de `starts_at` hasta `ends_at`; completar/cancelar el evento cierra la validación.
2. El servidor genera un PIN aleatorio de **6 dígitos**, como texto para conservar ceros iniciales, y una fila en `activity_checkin_codes`. Vigencia propuesta de 15 minutos, sin superar la ventana. Solo devuelve el PIN en claro al organizador al emitirlo. Si lo pierde, lo regenera.
3. El organizador lo comparte presencialmente. No aparece en el detalle público, QR del álbum ni automáticamente en el chat.
4. El participante inicia sesión, se apunta al evento respetando el cupo e ingresa el PIN. Debe tener cuenta activa e inscripción `joined`.
5. El backend valida el código y guarda `attendance_validated_at` y `attendance_code_id`. El cliente no puede escribir esas columnas. Repetir una validación exitosa es idempotente.
6. Se habilitan lectura privada y subida para esa cuenta/evento. El PIN sigue sirviendo para otros asistentes; no se consume globalmente.

El código se guarda como HMAC-SHA-256 de una representación inequívoca de `[code_id, activity_id, pin]` con secreto del servidor, y se compara en tiempo constante. No guardar el PIN ni SHA-256 simple de seis dígitos, que permitiría enumeración offline. El secreto estará fuera de la BD y del frontend; al implementar será configuración de seguridad, no una variable por tabla. Cambiar el secreto exige revocar/regenerar PIN vigentes, conservando asistencias registradas.

Propuesta de límites: 5 fallos por usuario/evento → bloqueo de 15 minutos (`pin_failed_attempts`, `pin_locked_until`), reinicio después del bloqueo y límites adicionales por cuenta/IP. Limitar también emisión de códigos. Rotar un código no reinicia intentos del participante. Para rotar, revocar la fila anterior e insertar otra en una transacción. El índice único permite un solo código no revocado por evento, incluso si el anterior venció: se revoca antes de emitir el siguiente.

### Transacción de validación

Usar un cliente `pg` y una transacción. Bloquear en orden actividad → código actual → inscripción (`SELECT ... FOR UPDATE`), revalidando condiciones tras los bloqueos. Comprobar la hora con `clock_timestamp()` después de esperar bloqueos, para no aceptar un PIN vencido durante la espera. Rotaciones, cierre, cancelación y expulsiones respetan el bloqueo de la actividad.

Ante PIN incorrecto, **confirmar el contador/bloqueo antes de devolver el error HTTP**: hacer rollback permitiría intentos infinitos. Ante éxito, registrar asistencia y restablecer contador. Si ya estaba validada y no revocada, responder éxito aunque el PIN original haya vencido. Una asistencia revocada requiere decisión explícita del organizador; este endpoint no la rehabilita.

El organizador tampoco obtiene asistencia por crear el evento: puede registrar explícitamente su propia asistencia ingresando el PIN. Administrar el álbum no concede automáticamente lectura de fotos privadas ni subida. Así la matriz es la misma para todas las cuentas.

El PIN compartido puede reenviarse: valida conocimiento del código, no prueba presencia física mediante GPS. La política actual confía en la entrega presencial. Una comprobación de proximidad sería un complemento futuro, no un requisito de este diseño.

## 5. Permisos de álbumes

| Situación | Ver álbum privado | Ver álbum público | Subir fotos |
| --- | --- | --- | --- |
| Sin asistencia validada | No | Sí | No |
| Con asistencia validada | Sí | Sí | Sí |

Asistencia válida: `attendance_validated_at IS NOT NULL AND attendance_revoked_at IS NULL` **para ese evento**, con cuenta activa. El mapa actual requiere sesión incluso para álbumes públicos; una futura vista web pública aún no está implementada. Inscripción, autoría del evento o QR no sustituyen la validación.

Se elimina la visibilidad individual de las fotos: **todas heredan la del álbum**. La privacidad se elige en `activities.album_visibility` y queda inmutable desde la publicación; `albums.visibility` debe coincidir. No se promete privacidad independiente por foto.

Salir voluntariamente después de asistir no borra ese hecho ni los permisos históricos. Revocar asistencia sí retira lectura privada/subida. Expulsar (`removed`) revoca asistencia en la misma transacción. Las fotos públicas siguen públicas y revocar asistencia no borra automáticamente fotos anteriores.

Actividad/álbum eliminados quedan inaccesibles; borradores/cancelados tampoco exponen álbumes. Fotos eliminadas se excluyen de lectura, conteo y ZIP. Aplicar permisos a listado, detalle por ID, foto individual, miniatura, descarga ZIP, emisión de URL firmada y subida, no solo a la tarjeta.

Los archivos están en almacenamiento privado, con URLs temporales emitidas tras autorizar. PostgreSQL guarda claves/metadatos. Las URLs ya emitidas conservan su vigencia hasta expirar; elegir TTL corto o servir mediante proxy si se requiere revocación inmediata.

QR = URL web con token largo independiente del PIN. Validar su hash, vigencia y revocación y luego los permisos del álbum. No autoriza asistencia ni subida anónima. Revocar el enlace invalida esa URL, no vuelve privado un álbum público accesible por otras rutas.

## 6. Filtros del mapa

**Mapa (implementado):** Activas: `GET /activities/map?south=...&west=...&north=...&east=...`, todo el área visible sin radio fijo. Finalizadas: `GET /activities/map?phase=finished&lat=...&lng=...&radiusMeters=1000`, radio máximo 10000 m. Hasta 200 resultados con `hasMore`. Los marcadores usan la miniatura pública de `activity_images`, nunca fotos del álbum. Activas incluye próximas/en curso. Finalizadas incluye eventos terminados con privacidad pública o asistencia validada para privados. Círculo coral en activas y blanco con borde/ícono negros en finalizadas; foto de referencia a color.

Condiciones de finalizadas:

1. `ST_DWithin(activity.location, punto_consulta, radio_metros)`.
2. `completed`, o `published` cuya hora de fin ya pasó. Borradores/canceladas no pasan a recuerdos por tener fechas antiguas.
3. Actividad y álbum con `deleted_at IS NULL`.
4. Privacidad pública, **o** el usuario tiene asistencia validada, no revocada y no está expulsado de ese evento privado.

`completed_at` conserva la finalización explícita. `ends_at` permite reconocer finalización por tiempo sin esperar un cron. `COALESCE(completed_at, ends_at)` sirve para mostrar/ordenar cuándo finalizó. El álbum se materializa al abrir el detalle finalizado; el mapa puede mostrarlo antes de esa inserción.

Ejemplo: un vóley terminado a 300 m con álbum privado aparece solo para asistentes validados. Un café terminado con álbum público aparece para cualquiera, pero solo sus asistentes validados suben fotos. Ambos aparecen en el filtro Finalizadas del mapa según permisos.

El usuario se obtiene de la sesión; nunca de un `userId` enviado para consultar privilegios ajenos. Sesiones inválidas se rechazan, no se degradan silenciosamente a acceso anónimo.

## 7. Integridad, índices y aplicación

- GiST en `activities.location` con `geography(Point,4326)`. `ST_DWithin` mide en metros y puede usar el índice. Construir puntos como **longitud, latitud**; validar rangos, números finitos y radio positivo (máximo sugerido 10 000 m). [PostGIS](https://postgis.net/docs/ST_DWithin.html).
- Índice espacial parcial para actividades no eliminadas `published/completed`; índices de fechas y organizador. La condición de tiempo permanece en la consulta, no en un índice parcial con `NOW()`.
- Paginación (máximo 100) y orden estable distancia/fecha/ID. Conteos calculados, no almacenados duplicados. “Gratis” es precio cero.
- `user_locations`: solo último GPS, precisión y vencimiento; radar apagado por defecto, consentimiento explícito y limpieza de posiciones vencidas. No es historial de movimientos y no es necesario para buscar recuerdos.
- FK/CHECK aseguran integridad, **no permisos**. Acciones autorizadas por casos de uso; móvil/web nunca reciben acceso directo al rol SQL del backend.
- Onboarding: nombre obligatorio y biografía opcional, sin institución. El CHECK exige nombre al completar el onboarding.
- Inscripción/cupo: bloquear actividad, contar participantes `joined` distintos del organizador y después insertar/reactivar; mismo bloqueo al cambiar cupo. El organizador conserva una fila técnica para las claves foráneas, pero no ocupa una plaza ni puede usar el endpoint de inscripción. No borrar inscripciones con mensajes: cambiar su estado.
- Chat: implementado para inscripción y cuenta activas, sin exigir PIN. `last_read_at` calcula no leídos por persona y los miembros se obtienen de participantes, sin tabla duplicada. Al finalizar/cancelar queda 24 horas en lectura; después se oculta y una tarea elimina mensajes a los siete días del cierre.
- Álbum: uno por actividad, creado/administrado por organizador mediante backend. Esa gestión de metadatos no evita la matriz de permisos de contenido. “Mis álbumes” consulta creador; “Compartidos” consulta asistencia a eventos ajenos.
- Subida: autorizar antes de cargar al almacenamiento y otra vez al confirmar metadatos; validar que el archivo temporal corresponda al usuario/álbum. Bloquear actividad → álbum → participante, coherente con revocaciones/borrados. Limpiar archivos temporales abandonados.
- Fechas `TIMESTAMPTZ`, zona IANA por actividad (default `America/Lima`) validada por backend y trigger `updated_at`. Impedir `completed_at` futuro y cambios de lugar/horario al iniciar. A partir de completada/cancelada no reabrir el mismo evento; crear otro para conservar historia.
- Recuperación: consumir token una sola vez, cambiar hash e invalidar sesiones/tokens pendientes en una transacción. Las sesiones actuales siguen en memoria hasta conectar su repositorio PostgreSQL.
- Cuentas suspendidas/eliminadas no se autentican ni realizan acciones. Borrado definitivo exige anonimización/limpieza de archivos; FK evitan pérdida accidental de contenido compartido.

Referencia de transacciones: [bloqueos de filas en PostgreSQL](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS). Estos protocolos deben implementarse; no se activan automáticamente al crear las tablas.

## 8. Integración y validación pendiente

Se conservan `users.id`, `email`, `password_hash`, `created_at`. Módulos hexagonales sugeridos: `user`, `activity` (incluye asistencia), `chat`, `album`. Compartir pool y `DATABASE_URL`; no un módulo/variable por tabla. Registro, perfil, CRUD administrativo y participación básica en actividades están integrados; PIN de asistencia, chat y álbumes aún requieren sus casos de uso.

Comprobar en una base aislada con PostGIS antes de integrar:

| Caso | Resultado esperado |
| --- | --- |
| Dentro/fuera/justo en el radio | Incluidos según `ST_DWithin`; igualdad incluida. |
| Futuro/en curso/finalizado por hora o estado | Futuro/en curso al mapa; finalizado a recuerdos si hay álbum accesible. |
| Borrador/cancelado antiguo, evento/álbum eliminado | Excluidos del listado de recuerdos. |
| Público sin asistencia | Lectura sí; subida no. |
| Privado inscrito sin PIN | Sin listado, lectura directa, ZIP ni subida. |
| Correcto/vencido/revocado/otro evento/5 fallos | Solo PIN vigente valida; intentos fallidos persisten. |
| Varios participantes con el mismo PIN | Cada uno obtiene asistencia independiente. |
| Repetición y rotación posterior | Idempotencia; asistencias previas permanecen. |
| Asistencia revocada/cuenta suspendida | Sin lectura privada ni subida; PIN no rehabilita revocación. |
| Salida voluntaria después de asistir | Mantiene permisos históricos sin revocación. |
| Cupo simultáneo, rotación PIN o revocación durante otra petición | Bloqueos evitan sobrecupo, validación con PIN retirado o subida tras revocar. |

No incluye mascotas, instituciones, directorio de locales, pagos, mensajes privados ni álbumes independientes. Estos archivos no implementan por sí solos un sistema de PIN funcional ni nuevas pantallas.

## Cambio de privacidad y mapa (implementado)

No ejecutar `schema.sql` sobre una base con datos. La privacidad se fija desde la publicación; el álbum solo se habilita después de finalizar, nunca al cancelar. El organizador puede confirmar su asistencia con PIN dentro de la misma ventana; queda fuera de cupos y contadores. Los metadatos y permisos están implementados; almacenamiento local privado, galería y endpoints de fotos están implementados (ver `../memories.md`).

## Imágenes de presentación y reseñas (implementado)

Las actividades no tienen categoría, dirección, punto de encuentro ni moneda (el precio es siempre en soles). Tablas:

- `activity_images`: hasta 5 imágenes públicas por actividad, gestionadas solo por el organizador mientras está en borrador o publicada. La de menor `position` es la principal. Cada una guarda la imagen (máx. 1600 px) y una miniatura de 240 px para el mapa, ambas sin EXIF, en el mismo almacenamiento privado que el álbum pero servidas por `GET /activity-images/:key` con caché `immutable`. Son independientes de `album_photos` y de su privacidad.
- `organizer_reviews`: una valoración (0–5) por asistente y actividad, con comentario opcional. El backend exige actividad finalizada (no cancelada), asistencia validada no revocada y que quien valora no sea el organizador (también lo impide un CHECK). El promedio incluye los 0.
