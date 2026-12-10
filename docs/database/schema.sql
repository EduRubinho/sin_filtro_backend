-- =============================================================================
-- SinFiltro · Esquema completo de PostgreSQL + PostGIS
--
-- Ejecutar UNA VEZ en una base nueva y vacía. Crea toda la estructura desde
-- cero: no migra datos ni modifica bases existentes.
-- Orden: extensiones → funciones comunes → usuarios → actividades → asistencia
--        → contenido de la actividad → álbumes → seguridad de cuentas.
-- =============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS postgis;

-- Mantiene updated_at al día en todas las tablas que lo tienen.
CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;


-- -----------------------------------------------------------------------------
-- Usuarios
-- -----------------------------------------------------------------------------

-- Cuenta, rol y perfil. El perfil se completa durante el onboarding.
CREATE TABLE public.users (
    id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email                   VARCHAR(254) NOT NULL CHECK (email = BTRIM(email) AND email <> ''),
    role                    VARCHAR(20) NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    password_hash           TEXT NOT NULL CHECK (password_hash <> ''),
    display_name            VARCHAR(80) CHECK (BTRIM(display_name) <> ''),
    bio                     VARCHAR(500),
    avatar_storage_key      TEXT,
    status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
    onboarding_completed_at TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (onboarding_completed_at IS NULL OR display_name IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_lower_unique ON public.users (LOWER(email));
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Solo la última posición, no un historial de movimientos.
-- Guardar una posición no habilita por sí solo su aparición en un radar de personas.
CREATE TABLE public.user_locations (
    user_id        BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    location       GEOGRAPHY(POINT, 4326) NOT NULL CHECK (NOT ST_IsEmpty(location::geometry)),
    accuracy_m     REAL CHECK (accuracy_m >= 0 AND accuracy_m < 'Infinity'::real),
    share_in_radar BOOLEAN NOT NULL DEFAULT FALSE,
    recorded_at    TIMESTAMPTZ NOT NULL,
    expires_at     TIMESTAMPTZ NOT NULL,
    CHECK (expires_at > recorded_at)
);
CREATE INDEX user_locations_geo_idx ON public.user_locations USING GIST (location);
CREATE INDEX user_locations_expiry_idx ON public.user_locations (expires_at);


-- -----------------------------------------------------------------------------
-- Actividades
-- -----------------------------------------------------------------------------

-- Cada actividad guarda su propio lugar: nombre breve + punto en el mapa.
-- Precio siempre en soles (PEN); 0 = Gratis.
-- capacity = máximo de participantes; el organizador no ocupa una plaza.
-- album_visibility queda fija desde la publicación (trigger más abajo).
CREATE TABLE public.activities (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organizer_id     BIGINT NOT NULL REFERENCES public.users(id),
    title            VARCHAR(140) NOT NULL CHECK (BTRIM(title) <> ''),
    description      TEXT NOT NULL DEFAULT '',
    location_name    VARCHAR(160) NOT NULL CHECK (BTRIM(location_name) <> ''),
    location         GEOGRAPHY(POINT, 4326) NOT NULL CHECK (NOT ST_IsEmpty(location::geometry)),
    starts_at        TIMESTAMPTZ NOT NULL,
    ends_at          TIMESTAMPTZ NOT NULL,
    time_zone        TEXT NOT NULL DEFAULT 'America/Lima',
    price            NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (price >= 0 AND price <> 'NaN'::numeric),
    capacity         INTEGER CHECK (capacity > 0),
    album_visibility TEXT NOT NULL DEFAULT 'private' CHECK (album_visibility IN ('private', 'public')),
    status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled', 'completed')),
    completed_at     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at       TIMESTAMPTZ,
    CHECK (ends_at > starts_at),
    CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
    CHECK (completed_at IS NULL OR completed_at >= starts_at)
);
CREATE INDEX activities_geo_idx ON public.activities USING GIST (location)
    WHERE deleted_at IS NULL AND status IN ('published', 'completed');
CREATE INDEX activities_start_idx ON public.activities (starts_at, id)
    WHERE deleted_at IS NULL AND status = 'published';
CREATE INDEX activities_end_idx ON public.activities (ends_at DESC, id DESC)
    WHERE deleted_at IS NULL AND status IN ('published', 'completed');
CREATE INDEX activities_organizer_idx ON public.activities (organizer_id);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.activities
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE FUNCTION public.lock_activity_album_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status <> 'draft' AND NEW.album_visibility <> OLD.album_visibility THEN
        RAISE EXCEPTION 'La privacidad queda fija desde la publicación' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER activity_album_visibility_locked BEFORE UPDATE ON public.activities
    FOR EACH ROW EXECUTE FUNCTION public.lock_activity_album_visibility();


-- -----------------------------------------------------------------------------
-- Asistencia: PIN de check-in y participantes
-- -----------------------------------------------------------------------------

-- PIN COMPARTIDO por evento, validado individualmente desde cada cuenta.
-- Se guarda HMAC-SHA-256(id + activity_id + PIN, secreto del backend), nunca el PIN.
-- Rotar = revocar la fila anterior e insertar una nueva en la misma transacción.
CREATE TABLE public.activity_checkin_codes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    activity_id BIGINT NOT NULL REFERENCES public.activities(id) ON DELETE CASCADE,
    issued_by   BIGINT NOT NULL REFERENCES public.users(id),
    pin_hash    TEXT NOT NULL CHECK (pin_hash ~ '^[0-9a-f]{64}$'),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    valid_from  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    UNIQUE (activity_id, id),
    CHECK (expires_at > valid_from),
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE UNIQUE INDEX activity_checkin_codes_current_idx ON public.activity_checkin_codes (activity_id)
    WHERE revoked_at IS NULL;
CREATE INDEX activity_checkin_codes_issuer_idx ON public.activity_checkin_codes (issued_by);

-- Inscripción y asistencia son independientes: apuntarse no valida asistencia.
-- El código de asistencia debe pertenecer al mismo evento (FK compuesta).
-- last_read_at alimenta el contador de mensajes no leídos del chat.
CREATE TABLE public.activity_participants (
    activity_id             BIGINT NOT NULL REFERENCES public.activities(id) ON DELETE CASCADE,
    user_id                 BIGINT NOT NULL REFERENCES public.users(id),
    status                  TEXT NOT NULL DEFAULT 'joined' CHECK (status IN ('joined', 'left', 'removed')),
    experience              TEXT CHECK (experience IN ('first_time', 'experienced')),
    introduction            VARCHAR(160),
    joined_at               TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    attendance_validated_at TIMESTAMPTZ,
    attendance_code_id      UUID,
    attendance_revoked_at   TIMESTAMPTZ,
    pin_failed_attempts     SMALLINT NOT NULL DEFAULT 0 CHECK (pin_failed_attempts BETWEEN 0 AND 5),
    pin_locked_until        TIMESTAMPTZ,
    last_read_at            TIMESTAMPTZ,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (activity_id, user_id),
    CONSTRAINT participant_attendance_code_fk FOREIGN KEY (activity_id, attendance_code_id)
        REFERENCES public.activity_checkin_codes (activity_id, id),
    CHECK ((attendance_validated_at IS NULL) = (attendance_code_id IS NULL)),
    CHECK (attendance_revoked_at IS NULL OR
        (attendance_validated_at IS NOT NULL AND attendance_revoked_at >= attendance_validated_at))
);
CREATE INDEX activity_participants_user_idx ON public.activity_participants (user_id, status);
CREATE INDEX activity_participants_attendance_idx ON public.activity_participants (user_id, activity_id)
    WHERE attendance_validated_at IS NOT NULL AND attendance_revoked_at IS NULL;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.activity_participants
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- El organizador siempre tiene su fila de participante. Se comprueba al final
-- de la transacción, así que actividad y organizador se insertan juntos.
CREATE FUNCTION public.organizer_is_member(target_activity BIGINT) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT EXISTS (
        SELECT 1 FROM public.activities a
        WHERE a.id = target_activity AND NOT EXISTS (
            SELECT 1 FROM public.activity_participants p
            WHERE p.activity_id = a.id AND p.user_id = a.organizer_id
        )
    );
$$;

CREATE FUNCTION public.check_activity_organizer_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT public.organizer_is_member(NEW.id) THEN
        RAISE EXCEPTION 'El organizador debe ser participante de su actividad' USING ERRCODE = '23503';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER activities_organizer_membership
    AFTER INSERT OR UPDATE OF organizer_id ON public.activities
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.check_activity_organizer_membership();

CREATE FUNCTION public.check_participant_organizer_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT public.organizer_is_member(OLD.activity_id) THEN
        RAISE EXCEPTION 'No se puede quitar al organizador de su actividad' USING ERRCODE = '23503';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER participants_organizer_membership
    AFTER DELETE ON public.activity_participants
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.check_participant_organizer_membership();


-- -----------------------------------------------------------------------------
-- Contenido de la actividad: imágenes, reseñas y chat
-- -----------------------------------------------------------------------------

-- Imágenes públicas de presentación (máx. 5, lo controla el backend). Son
-- independientes del álbum. position 0 = principal (detalle, tarjetas y mapa).
-- thumb_key = miniatura cuadrada para marcadores y tarjetas.
CREATE TABLE public.activity_images (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id BIGINT NOT NULL REFERENCES public.activities(id) ON DELETE CASCADE,
    uploaded_by BIGINT NOT NULL REFERENCES public.users(id),
    storage_key TEXT NOT NULL UNIQUE CHECK (storage_key ~ '^[a-f0-9-]{36}\.jpg$'),
    thumb_key   TEXT NOT NULL UNIQUE CHECK (thumb_key ~ '^[a-f0-9-]{36}\.jpg$'),
    position    SMALLINT NOT NULL CHECK (position >= 0),
    width       INTEGER NOT NULL CHECK (width > 0),
    height      INTEGER NOT NULL CHECK (height > 0),
    upload_id   TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (uploaded_by, upload_id)
);
CREATE INDEX activity_images_activity_idx ON public.activity_images (activity_id, position);

-- Una valoración (0–5) por asistente y actividad. El backend exige asistencia
-- validada y actividad finalizada (no cancelada); nadie se valora a sí mismo.
CREATE TABLE public.organizer_reviews (
    activity_id  BIGINT NOT NULL REFERENCES public.activities(id) ON DELETE CASCADE,
    reviewer_id  BIGINT NOT NULL REFERENCES public.users(id),
    organizer_id BIGINT NOT NULL REFERENCES public.users(id),
    rating       SMALLINT NOT NULL CHECK (rating BETWEEN 0 AND 5),
    comment      VARCHAR(500),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (activity_id, reviewer_id),
    CHECK (reviewer_id <> organizer_id)
);
CREATE INDEX organizer_reviews_organizer_idx ON public.organizer_reviews (organizer_id, created_at DESC);
CREATE INDEX organizer_reviews_reviewer_idx ON public.organizer_reviews (reviewer_id);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.organizer_reviews
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Un chat por actividad; sus miembros son los participantes.
CREATE TABLE public.activity_messages (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id            BIGINT NOT NULL,
    sender_id              BIGINT NOT NULL,
    body                   TEXT,
    attachment_storage_key TEXT,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    edited_at              TIMESTAMPTZ,
    deleted_at             TIMESTAMPTZ,
    FOREIGN KEY (activity_id, sender_id)
        REFERENCES public.activity_participants (activity_id, user_id) ON DELETE CASCADE,
    CHECK ((body IS NOT NULL AND BTRIM(body) <> '')
        OR (attachment_storage_key IS NOT NULL AND BTRIM(attachment_storage_key) <> ''))
);
CREATE INDEX activity_messages_history_idx ON public.activity_messages (activity_id, id DESC);
CREATE INDEX activity_messages_sender_idx ON public.activity_messages (sender_id);


-- -----------------------------------------------------------------------------
-- Álbumes (recuerdos)
-- -----------------------------------------------------------------------------

-- Máximo un álbum por actividad. Se habilita al finalizar la actividad y su
-- privacidad debe coincidir con activities.album_visibility (trigger).
CREATE TABLE public.albums (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id BIGINT NOT NULL UNIQUE REFERENCES public.activities(id) ON DELETE CASCADE,
    created_by  BIGINT NOT NULL,
    title       VARCHAR(140) NOT NULL CHECK (BTRIM(title) <> ''),
    visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at  TIMESTAMPTZ,
    FOREIGN KEY (activity_id, created_by)
        REFERENCES public.activity_participants (activity_id, user_id)
);
CREATE INDEX albums_creator_idx ON public.albums (created_by);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.albums
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE FUNCTION public.check_album_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    activity public.activities;
BEGIN
    SELECT * INTO activity FROM public.activities WHERE id = NEW.activity_id FOR SHARE;
    IF activity.album_visibility <> NEW.visibility THEN
        RAISE EXCEPTION 'La privacidad del álbum debe coincidir con la actividad' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'INSERT' AND (activity.deleted_at IS NOT NULL OR NOT
        (activity.status = 'completed' OR (activity.status = 'published' AND activity.ends_at <= clock_timestamp()))) THEN
        RAISE EXCEPTION 'El álbum se habilita al finalizar la actividad' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER album_visibility_matches BEFORE INSERT OR UPDATE ON public.albums
    FOR EACH ROW EXECUTE FUNCTION public.check_album_visibility();

-- upload_id hace idempotentes los reintentos de subida de cada autor.
CREATE TABLE public.album_photos (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    album_id    BIGINT NOT NULL REFERENCES public.albums(id) ON DELETE CASCADE,
    uploaded_by BIGINT NOT NULL REFERENCES public.users(id),
    storage_key TEXT NOT NULL UNIQUE CHECK (BTRIM(storage_key) <> ''),
    caption     VARCHAR(500),
    size_bytes  INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    width       INTEGER NOT NULL DEFAULT 0 CHECK (width >= 0),
    height      INTEGER NOT NULL DEFAULT 0 CHECK (height >= 0),
    upload_id   TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at  TIMESTAMPTZ,
    UNIQUE (uploaded_by, upload_id)
);
CREATE INDEX album_photos_album_idx ON public.album_photos (album_id, id);
CREATE INDEX album_photos_uploader_idx ON public.album_photos (uploaded_by);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.album_photos
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- QR = URL con un token aleatorio; en BD solo se guarda su hash SHA-256.
-- El enlace no omite las reglas de visibilidad ni autoriza subidas anónimas.
CREATE TABLE public.album_links (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    album_id   BIGINT NOT NULL REFERENCES public.albums(id) ON DELETE CASCADE,
    created_by BIGINT NOT NULL REFERENCES public.users(id),
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    CHECK (expires_at > created_at)
);
CREATE INDEX album_links_album_idx ON public.album_links (album_id);
CREATE INDEX album_links_creator_idx ON public.album_links (created_by);


-- -----------------------------------------------------------------------------
-- Seguridad de cuentas (preparado; el backend actual aún no lo usa)
-- -----------------------------------------------------------------------------

CREATE TABLE public.user_sessions (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    CHECK (expires_at > created_at)
);
CREATE INDEX user_sessions_user_idx ON public.user_sessions (user_id);
CREATE INDEX user_sessions_expiry_idx ON public.user_sessions (expires_at);

CREATE TABLE public.password_reset_tokens (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    CHECK (expires_at > created_at)
);
CREATE INDEX password_reset_tokens_user_idx ON public.password_reset_tokens (user_id);
CREATE INDEX password_reset_tokens_expiry_idx ON public.password_reset_tokens (expires_at);

COMMIT;
