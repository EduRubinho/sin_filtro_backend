import { MAP_PAGE_SIZE, type MapSearch, type MapActivity, type MapActivities } from '../domain/MapActivity.ts';
import { activityImageUrl } from '../domain/ActivityImage.ts';
import { avatarUrl } from '../../user/domain/UserAvatar.ts';
import type { Pool, PoolClient } from 'pg';
import type { EventRepository } from '../domain/EventRepository.ts';
import { patchEventInput, patchOwnedEventInput, type ActivityDetail, type ActivityParticipant, type Event, type EventInput } from '../domain/Event.ts';
import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';
import { ConflictError } from '../../shared/domain/ConflictError.ts';
import type { PlanRelation, UserPlan, UserPlans } from '../domain/UserPlan.ts';

const columns = `id::text, organizer_id::text AS "organizerId",
 title, description, location_name AS "locationName",
 ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude,
 starts_at AS "startsAt", ends_at AS "endsAt", time_zone AS "timeZone", price::float8,
 album_visibility AS "albumVisibility", capacity, status, completed_at AS "completedAt", created_at AS "createdAt", updated_at AS "updatedAt"`;
type Row = Omit<Event, 'startsAt' | 'endsAt' | 'completedAt' | 'createdAt' | 'updatedAt'> & {
  startsAt: Date; endsAt: Date; completedAt: Date | null; createdAt: Date; updatedAt: Date;
};
type PlanRow = Omit<UserPlan, 'startsAt' | 'endsAt' | 'thumbUrl' | 'review'> & { startsAt: Date; endsAt: Date; thumbKey: string | null;
  canReview: boolean; myRating: number | null; myComment: string | null };
/** Miniatura de la imagen principal de presentación; nunca una foto de álbum. */
export const primaryThumb = (alias: string) => `(SELECT i.thumb_key FROM public.activity_images i WHERE i.activity_id=${alias}.id ORDER BY i.position, i.id LIMIT 1)`;
function map(row: Row): Event {
  return { ...row, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}
function values(v: EventInput) {
  return [v.organizerId, v.title, v.description, v.locationName,
    v.longitude, v.latitude, v.startsAt, v.endsAt, v.timeZone, v.price, v.capacity, v.status, v.albumVisibility];
}
export class PostgresEventRepository implements EventRepository {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }
  async findForMap(search: MapSearch): Promise<MapActivities> {
    type MapRow = Omit<MapActivity, 'startsAt' | 'endsAt' | 'thumbUrl'> & { startsAt: Date; endsAt: Date; thumbKey: string | null };
    const select = `SELECT CASE WHEN a.status='completed' OR a.ends_at<=CURRENT_TIMESTAMP THEN 'finished' WHEN a.starts_at<=CURRENT_TIMESTAMP THEN 'ongoing' ELSE 'upcoming' END AS phase,
        a.id::text, a.title, a.description, a.location_name AS "locationName",
        ST_Y(a.location::geometry) AS latitude, ST_X(a.location::geometry) AS longitude,
        a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.time_zone AS "timeZone", a.price::float8,
        ST_Distance(a.location, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) AS "distanceMeters",
        ${primaryThumb('a')} AS "thumbKey"
      FROM public.activities a`;
    let result;
    if (search.phase === 'active') {
      // Todo lo visible en pantalla, sin radio fijo. Un área enorme omite el filtro espacial; el límite protege la carga.
      const { south, west, north, east } = search.bounds;
      const wide = east - west >= 180 || north - south >= 90;
      result = await this.pool.query<MapRow>(`${select}
        WHERE a.deleted_at IS NULL AND a.status='published' AND a.ends_at>CURRENT_TIMESTAMP
          AND ($3::boolean OR ST_Intersects(a.location, ST_MakeEnvelope($4,$5,$6,$7,4326)::geography))
        ORDER BY a.starts_at, a.id LIMIT ${MAP_PAGE_SIZE + 1}`, [(west + east) / 2, (south + north) / 2, wide, west, south, east, north]);
    } else {
      // Finalizadas: álbum público o asistencia validada del lector; privadas no se revelan a terceros.
      result = await this.pool.query<MapRow>(`${select}
        WHERE a.deleted_at IS NULL AND (a.status='completed' OR (a.status='published' AND a.ends_at<=CURRENT_TIMESTAMP))
          AND NOT EXISTS (SELECT 1 FROM public.albums b WHERE b.activity_id=a.id AND b.deleted_at IS NOT NULL)
          AND (a.album_visibility='public' OR EXISTS (SELECT 1 FROM public.activity_participants p
            WHERE p.activity_id=a.id AND p.user_id=$4 AND p.status<>'removed'
              AND p.attendance_validated_at IS NOT NULL AND p.attendance_revoked_at IS NULL))
          AND ST_DWithin(a.location, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)
        ORDER BY "distanceMeters", a.id LIMIT ${MAP_PAGE_SIZE + 1}`, [search.longitude, search.latitude, search.radiusMeters, search.viewerId ?? null]);
    }
    return { activities: result.rows.slice(0, MAP_PAGE_SIZE).map(({ thumbKey, ...row }) => ({ ...row,
      startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), thumbUrl: thumbKey ? activityImageUrl(thumbKey) : null })),
      hasMore: result.rows.length > MAP_PAGE_SIZE };
  }
  async findPlans(userId: string): Promise<UserPlans> {
    await this.completeExpired(this.pool);
    const result = await this.pool.query<PlanRow>(`
      WITH related AS (
        SELECT a.*, 'organizer'::text AS relation
        FROM public.activities a
        WHERE a.organizer_id=$1
        UNION ALL
        SELECT a.*, 'participant'::text AS relation
        FROM public.activities a
        JOIN public.activity_participants membership ON membership.activity_id=a.id
        WHERE membership.user_id=$1 AND membership.status='joined' AND a.organizer_id<>$1
      ), ranked AS (
        SELECT a.id::text, a.title, a.location_name AS "locationName", ${primaryThumb('a')} AS "thumbKey",
          a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.status, a.capacity, a.relation,
          (SELECT count(*)::int FROM public.activity_participants participant
            WHERE participant.activity_id=a.id AND participant.status='joined' AND participant.user_id<>a.organizer_id) AS "participantCount",
          CASE WHEN a.status='published' THEN TRUE
            WHEN a.status='completed' THEN a.ends_at+interval '24 hours'>clock_timestamp()
            WHEN a.status='cancelled' THEN a.updated_at+interval '24 hours'>clock_timestamp()
            ELSE FALSE END AS "chatAvailable",
          a.status<>'published' AS "chatReadOnly",
          (SELECT count(*)::int FROM public.activity_messages message
            JOIN public.activity_participants viewer ON viewer.activity_id=message.activity_id AND viewer.user_id=$1
            WHERE message.activity_id=a.id AND message.deleted_at IS NULL AND message.sender_id<>$1
              AND message.created_at>COALESCE(viewer.last_read_at,'-infinity'::timestamptz)) AS "unreadCount",
          (a.relation='participant' AND a.status='completed' AND EXISTS (SELECT 1 FROM public.activity_participants attended
            WHERE attended.activity_id=a.id AND attended.user_id=$1 AND attended.attendance_validated_at IS NOT NULL
              AND attended.attendance_revoked_at IS NULL)) AS "canReview",
          mine.rating AS "myRating", mine.comment AS "myComment",
          row_number() OVER (PARTITION BY a.relation ORDER BY
            CASE a.status WHEN 'published' THEN 0 WHEN 'cancelled' THEN 1 ELSE 2 END,
            CASE WHEN a.status='published' THEN a.starts_at END ASC,
            CASE WHEN a.status<>'published' THEN a.ends_at END DESC, a.id DESC) AS position
        FROM related a
        LEFT JOIN public.organizer_reviews mine ON mine.activity_id=a.id AND mine.reviewer_id=$1
        WHERE a.deleted_at IS NULL AND a.status IN ('published','cancelled','completed')
      )
      SELECT id,title,"locationName","thumbKey","startsAt","endsAt",status,capacity,"participantCount",relation,
        "chatAvailable","chatReadOnly","unreadCount","canReview","myRating","myComment"
      FROM ranked WHERE position<=100 ORDER BY relation,position`, [userId]);
    const plans = result.rows.map(({ thumbKey, canReview, myRating, myComment, ...row }) => ({ ...row, relation: row.relation as PlanRelation,
      thumbUrl: thumbKey ? activityImageUrl(thumbKey) : null,
      review: { canReview, mine: canReview && myRating !== null ? { rating: myRating, comment: myComment } : null },
      startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }));
    return { organized: plans.filter(plan => plan.relation === 'organizer'),
      participating: plans.filter(plan => plan.relation === 'participant') };
  }
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  private async completeExpired(client: Pool | PoolClient, id?: string) {
    await client.query(`UPDATE public.activities SET status='completed', completed_at=ends_at, updated_at=clock_timestamp()
      WHERE status='published' AND deleted_at IS NULL AND ends_at <= clock_timestamp()
        AND ($1::bigint IS NULL OR id=$1)`, [id ?? null]);
  }
  private async detail(client: PoolClient, id: string, viewerId: string): Promise<ActivityDetail | null> {
    const result = await client.query<Row>(`SELECT ${columns} FROM public.activities
      WHERE id=$1 AND deleted_at IS NULL AND (status <> 'draft' OR organizer_id=$2)`, [id, viewerId]);
    if (!result.rows[0]) return null;
    const event = map(result.rows[0]);
    const people = await client.query<{ id: string; displayName: string; avatarKey: string | null; joinedAt: Date }>(`
      SELECT u.id::text, COALESCE(NULLIF(BTRIM(u.display_name),''), split_part(u.email,'@',1)) AS "displayName",
        u.avatar_storage_key AS "avatarKey", p.joined_at AS "joinedAt"
      FROM public.activity_participants p JOIN public.users u ON u.id=p.user_id
      WHERE p.activity_id=$1 AND p.status='joined' AND p.user_id <> $2
      ORDER BY p.joined_at, p.user_id`, [id, event.organizerId]);
    const organizer = await client.query<{ id: string; displayName: string; avatarKey: string | null }>(`
      SELECT u.id::text, COALESCE(NULLIF(BTRIM(u.display_name),''), split_part(u.email,'@',1)) AS "displayName",
        u.avatar_storage_key AS "avatarKey"
      FROM public.activities a JOIN public.users u ON u.id=a.organizer_id WHERE a.id=$1`, [id]);
    const participants = people.rows.map(({ avatarKey, ...person }) => ({ ...person, avatarUrl: avatarUrl(avatarKey), joinedAt: person.joinedAt.toISOString() }));
    const participantCount = participants.length;
    const membership = await client.query<{ status: string; validated: boolean; chatAvailable: boolean; unreadCount: number }>(`
      SELECT p.status, (p.status<>'removed' AND p.attendance_validated_at IS NOT NULL AND p.attendance_revoked_at IS NULL) AS validated,
        CASE WHEN a.status='published' THEN TRUE
          WHEN a.status='completed' THEN a.ends_at+interval '24 hours'>clock_timestamp()
          WHEN a.status='cancelled' THEN a.updated_at+interval '24 hours'>clock_timestamp()
          ELSE FALSE END AS "chatAvailable",
        (SELECT count(*)::int FROM public.activity_messages m WHERE m.activity_id=a.id AND m.deleted_at IS NULL
          AND m.sender_id<>$2 AND m.created_at>COALESCE(p.last_read_at,'-infinity'::timestamptz)) AS "unreadCount"
      FROM public.activity_participants p JOIN public.activities a ON a.id=p.activity_id
      WHERE p.activity_id=$1 AND p.user_id=$2`, [id, viewerId]);
    const member = membership.rows[0];
    const isMember = member?.status === 'joined';
    const validated = !!member?.validated;
    const existingAlbum = await client.query('SELECT deleted_at FROM public.albums WHERE activity_id=$1', [id]);
    const enabled = event.status === 'completed' && !existingAlbum.rows[0]?.deleted_at;
    // El álbum se materializa al consultar una actividad finalizada; nunca al publicar/cancelar.
    if (enabled) await client.query(`INSERT INTO public.albums(activity_id,created_by,title,visibility)
      VALUES($1,$2,$3,$4) ON CONFLICT(activity_id) DO NOTHING`, [id,event.organizerId,event.title,event.albumVisibility]);
    const images = await client.query<{ id: string; storageKey: string; thumbKey: string; width: number; height: number }>(`
      SELECT id::text, storage_key AS "storageKey", thumb_key AS "thumbKey", width, height FROM public.activity_images
      WHERE activity_id=$1 ORDER BY position, id`, [id]);
    const mine = await client.query<{ rating: number; comment: string | null }>(`SELECT rating, comment FROM public.organizer_reviews
      WHERE activity_id=$1 AND reviewer_id=$2`, [id, viewerId]);
    const isOrganizer = event.organizerId === viewerId;
    return { ...event, album: { enabled, canView: enabled && (event.albumVisibility === 'public' || validated), canUpload: enabled && validated },
      images: images.rows.map(image => ({ id: image.id, url: activityImageUrl(image.storageKey), thumbUrl: activityImageUrl(image.thumbKey), width: image.width, height: image.height })),
      chat: { available: isMember && !!member?.chatAvailable && event.status !== 'draft', readOnly: event.status !== 'published', unreadCount: isMember ? member.unreadCount : 0 },
      review: { canReview: event.status === 'completed' && validated && !isOrganizer, mine: mine.rows[0] ?? null },
      organizer: { id: organizer.rows[0].id, displayName: organizer.rows[0].displayName, avatarUrl: avatarUrl(organizer.rows[0].avatarKey) }, participants, participantCount,
      availableSpots: event.capacity === null ? null : Math.max(0, event.capacity - participantCount),
      viewer: { isOrganizer, isJoined: participants.some(person => person.id === viewerId) } };
  }
  create(input: EventInput): Promise<Event> {
    return this.transaction(async client => {
      // El organizador siempre es una cuenta user activa, venga del administrador o de la propia sesión.
      const organizer = await client.query("SELECT id FROM public.users WHERE id = $1 AND role = 'user' AND status = 'active' FOR SHARE", [input.organizerId]);
      if (!organizer.rowCount) throw new InvalidArgumentError('El organizador debe ser un usuario con rol user y estado active.');
      const result = await client.query<Row>(`INSERT INTO public.activities
        (organizer_id, title, description, location_name, location,
         starts_at, ends_at, time_zone, price, capacity, status, album_visibility)
        VALUES ($1,$2,$3,$4,ST_SetSRID(ST_MakePoint($5,$6),4326)::geography,$7,$8,$9,$10,$11,$12,$13)
        RETURNING ${columns}`, values(input));
      const event = map(result.rows[0]);
      await client.query('INSERT INTO public.activity_participants (activity_id, user_id) VALUES ($1,$2)', [event.id, input.organizerId]);
      return event;
    });
  }
  async findAll(limit: number, offset: number): Promise<Event[]> {
    await this.completeExpired(this.pool);
    const result = await this.pool.query<Row>(`SELECT ${columns} FROM public.activities WHERE deleted_at IS NULL ORDER BY id DESC LIMIT $1 OFFSET $2`, [limit, offset]);
    return result.rows.map(map);
  }
  async findById(id: string): Promise<Event | null> {
    await this.completeExpired(this.pool, id);
    const result = await this.pool.query<Row>(`SELECT ${columns} FROM public.activities WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return result.rows[0] ? map(result.rows[0]) : null;
  }
  findDetail(id: string, viewerId: string): Promise<ActivityDetail | null> {
    return this.transaction(async client => {
      await this.completeExpired(client, id);
      return this.detail(client, id, viewerId);
    });
  }
  async findParticipants(id: string, viewerId: string): Promise<ActivityParticipant[] | null> {
    const event = await this.findDetail(id, viewerId);
    return event?.participants ?? null;
  }
  async join(id: string, userId: string): Promise<ActivityDetail | null> {
    const found = await this.transaction(async client => {
      await this.completeExpired(client, id);
      const result = await client.query<{ organizerId: string; status: string; capacity: number | null; ends_at: Date }>(`
        SELECT organizer_id::text AS "organizerId", status, capacity, ends_at FROM public.activities
        WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      const event = result.rows[0];
      if (!event) return false;
      if (event.organizerId === userId) throw new ConflictError('El organizador ya pertenece a la actividad y no puede inscribirse.');
      const now = (await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0].now;
      if (event.status !== 'published' || event.ends_at <= now) throw new ConflictError('Solo puedes unirte a una actividad publicada y vigente.');
      const existing = await client.query<{ status: string }>('SELECT status FROM public.activity_participants WHERE activity_id=$1 AND user_id=$2', [id, userId]);
      if (existing.rows[0]?.status === 'removed') throw new ConflictError('No puedes volver a inscribirte después de una expulsión.');
      if (existing.rows[0]?.status === 'joined') return true;
      const count = await client.query<{ count: string }>(`SELECT count(*) FROM public.activity_participants
        WHERE activity_id=$1 AND status='joined' AND user_id <> $2`, [id, event.organizerId]);
      if (event.capacity !== null && Number(count.rows[0].count) >= event.capacity) throw new ConflictError('La actividad ya alcanzó su capacidad máxima.');
      await client.query(`INSERT INTO public.activity_participants (activity_id,user_id,status,joined_at,updated_at)
        VALUES ($1,$2,'joined',clock_timestamp(),clock_timestamp())
        ON CONFLICT (activity_id,user_id) DO UPDATE SET status='joined', joined_at=clock_timestamp(), updated_at=clock_timestamp()`, [id, userId]);
      return true;
    });
    return found ? this.findDetail(id, userId) : null;
  }
  async leave(id: string, userId: string): Promise<ActivityDetail | null> {
    const found = await this.transaction(async client => {
      await this.completeExpired(client, id);
      const result = await client.query<{ organizerId: string }>(`SELECT organizer_id::text AS "organizerId" FROM public.activities
        WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!result.rows[0]) return false;
      if (result.rows[0].organizerId === userId) throw new ConflictError('El organizador no puede retirarse de su propia actividad. Puede cancelarla.');
      await client.query(`UPDATE public.activity_participants SET status='left', updated_at=clock_timestamp()
        WHERE activity_id=$1 AND user_id=$2 AND status='joined'`, [id, userId]);
      return true;
    });
    return found ? this.findDetail(id, userId) : null;
  }
  async updateOwned(id: string, organizerId: string, input: unknown): Promise<ActivityDetail | null> {
    const found = await this.transaction(async client => {
      await this.completeExpired(client, id);
      const current = await client.query<Row>(`SELECT ${columns} FROM public.activities
        WHERE id=$1 AND organizer_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, organizerId]);
      if (!current.rows[0]) return false;
      const previous = map(current.rows[0]);
      const next = patchOwnedEventInput(previous, input);
      const count = await client.query<{ count: string }>(`SELECT count(*) FROM public.activity_participants
        WHERE activity_id=$1 AND status='joined' AND user_id <> $2`, [id, organizerId]);
      if (next.capacity !== null && next.capacity < Number(count.rows[0].count)) {
        throw new ConflictError('El cupo no puede ser menor que el número de participantes inscritos.');
      }
      await client.query(`UPDATE public.activities SET
        title=$2,description=$3,location_name=$4,
        location=ST_SetSRID(ST_MakePoint($5,$6),4326)::geography, starts_at=$7,ends_at=$8,time_zone=$9,
        price=$10,capacity=$11,status=$12,album_visibility=$13,updated_at=clock_timestamp()
        WHERE id=$14 AND organizer_id=$1`, [...values(next), id]);
      return true;
    });
    return found ? this.findDetail(id, organizerId) : null;
  }
  async cancelOwned(id: string, organizerId: string): Promise<ActivityDetail | null> {
    const found = await this.transaction(async client => {
      await this.completeExpired(client, id);
      const result = await client.query<{ status: string }>(`SELECT status FROM public.activities
        WHERE id=$1 AND organizer_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, organizerId]);
      if (!result.rows[0]) return false;
      if (result.rows[0].status === 'completed') throw new ConflictError('Una actividad finalizada ya no puede cancelarse.');
      if (result.rows[0].status !== 'cancelled') {
        await client.query(`UPDATE public.activities SET status='cancelled', completed_at=NULL, updated_at=clock_timestamp()
          WHERE id=$1`, [id]);
      }
      return true;
    });
    return found ? this.findDetail(id, organizerId) : null;
  }
  update(id: string, input: unknown): Promise<Event | null> {
    return this.transaction(async client => {
      await this.completeExpired(client, id);
      const current = await client.query<Row>(`SELECT ${columns} FROM public.activities WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!current.rows[0]) return null;
      const previous = map(current.rows[0]);
      const next = patchEventInput(previous, input);
      const count = await client.query<{ count: string }>("SELECT count(*) FROM public.activity_participants WHERE activity_id = $1 AND status = 'joined' AND user_id <> $2", [id, previous.organizerId]);
      if (next.capacity !== null && next.capacity < Number(count.rows[0].count)) throw new ConflictError('El cupo no puede ser menor que el número de participantes inscritos.');
      const result = await client.query<Row>(`UPDATE public.activities SET
        title=$2,description=$3,location_name=$4,
        location=ST_SetSRID(ST_MakePoint($5,$6),4326)::geography, starts_at=$7,ends_at=$8,time_zone=$9,
        price=$10,capacity=$11,status=$12,album_visibility=$13,
        completed_at=CASE WHEN $12='completed' THEN COALESCE(completed_at,clock_timestamp()) ELSE NULL END,
        updated_at=clock_timestamp() WHERE id=$14 AND organizer_id=$1 RETURNING ${columns}`, [...values(next), id]);
      return map(result.rows[0]);
    });
  }
  async delete(id: string): Promise<boolean> {
    const result = await this.pool.query('UPDATE public.activities SET deleted_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=$1 AND deleted_at IS NULL', [id]);
    return result.rowCount === 1;
  }
}
