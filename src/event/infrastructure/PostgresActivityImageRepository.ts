import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { PhotoStorage } from '../../album/domain/Album.ts';
import { ConflictError } from '../../shared/domain/ConflictError.ts';
import { AuthError } from '../../user/domain/AuthError.ts';
import { EventNotFoundError, type ActivityImage } from '../domain/Event.ts';
import { activityImageUrl, MAX_ACTIVITY_IMAGES, type ActivityImageRepository, type ProcessedActivityImage } from '../domain/ActivityImage.ts';

type Row = { id: string; storageKey: string; thumbKey: string; width: number; height: number };
const fields = `id::text, storage_key AS "storageKey", thumb_key AS "thumbKey", width, height`;
const image = (row: Row): ActivityImage => ({ id: row.id, url: activityImageUrl(row.storageKey), thumbUrl: activityImageUrl(row.thumbKey), width: row.width, height: row.height });

export class PostgresActivityImageRepository implements ActivityImageRepository {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  /** Bloquea la actividad y exige que la sesión sea su organizador y que siga abierta. */
  private async owned(client: PoolClient, activityId: string, organizerId: string) {
    const result = await client.query<{ organizerId: string; status: string }>(`SELECT organizer_id::text AS "organizerId", status
      FROM public.activities WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [activityId]);
    const row = result.rows[0];
    if (!row) throw new EventNotFoundError();
    if (row.organizerId !== organizerId) throw new AuthError('FORBIDDEN');
    if (!['draft', 'published'].includes(row.status)) throw new ConflictError('Las imágenes solo pueden cambiarse mientras la actividad está abierta.');
  }
  private async rows(client: Pool | PoolClient, activityId: string) {
    return (await client.query<Row>(`SELECT ${fields} FROM public.activity_images WHERE activity_id=$1 ORDER BY position, id`, [activityId])).rows.map(image);
  }
  async list(activityId: string) {
    const exists = await this.pool.query(`SELECT 1 FROM public.activities WHERE id=$1 AND deleted_at IS NULL AND status<>'draft'`, [activityId]);
    if (!exists.rowCount) throw new EventNotFoundError();
    return this.rows(this.pool, activityId);
  }
  async add(activityId: string, organizerId: string, uploadId: string, processed: ProcessedActivityImage, storage: PhotoStorage) {
    const storageKey = `${randomUUID()}.jpg`, thumbKey = `${randomUUID()}.jpg`;
    let written = false;
    try {
      return await this.transaction(async client => {
        await this.owned(client, activityId, organizerId);
        const previous = await client.query<Row & { activityId: string }>(`SELECT ${fields}, activity_id::text AS "activityId" FROM public.activity_images
          WHERE uploaded_by=$1 AND upload_id=$2`, [organizerId, uploadId]);
        if (previous.rows[0]) {
          if (previous.rows[0].activityId !== activityId) throw new ConflictError('Esta subida ya fue usada.');
          return image(previous.rows[0]); // reintento idempotente
        }
        const count = await client.query<{ count: number; next: number }>(`SELECT count(*)::int AS count, COALESCE(max(position)+1,0)::int AS next
          FROM public.activity_images WHERE activity_id=$1`, [activityId]);
        if (count.rows[0].count >= MAX_ACTIVITY_IMAGES) throw new ConflictError(`Cada actividad admite hasta ${MAX_ACTIVITY_IMAGES} imágenes.`);
        await storage.write(storageKey, processed.data);
        await storage.write(thumbKey, processed.thumb);
        written = true;
        const inserted = await client.query<Row>(`INSERT INTO public.activity_images
          (activity_id, uploaded_by, storage_key, thumb_key, position, width, height, upload_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${fields}`,
          [activityId, organizerId, storageKey, thumbKey, count.rows[0].next, processed.width, processed.height, uploadId]);
        return image(inserted.rows[0]);
      });
    } catch (error) {
      if (written) await Promise.all([storage.remove(storageKey), storage.remove(thumbKey)]).catch(() => console.error('Archivo de imagen pendiente de limpieza.'));
      throw error;
    }
  }
  remove(activityId: string, imageId: string, organizerId: string) {
    return this.transaction(async client => {
      await this.owned(client, activityId, organizerId);
      const removed = await client.query<{ storageKey: string; thumbKey: string }>(`DELETE FROM public.activity_images
        WHERE id=$1 AND activity_id=$2 RETURNING storage_key AS "storageKey", thumb_key AS "thumbKey"`, [imageId, activityId]);
      if (!removed.rows[0]) throw new EventNotFoundError();
      return [removed.rows[0].storageKey, removed.rows[0].thumbKey];
    });
  }
  makePrimary(activityId: string, imageId: string, organizerId: string) {
    return this.transaction(async client => {
      await this.owned(client, activityId, organizerId);
      const found = await client.query('SELECT 1 FROM public.activity_images WHERE id=$1 AND activity_id=$2', [imageId, activityId]);
      if (!found.rowCount) throw new EventNotFoundError();
      // Renumera: la elegida pasa a 0 y el resto conserva su orden relativo.
      await client.query(`UPDATE public.activity_images i SET position=ordered.position FROM (
          SELECT id, (row_number() OVER (ORDER BY (id=$1) DESC, position, id) - 1)::smallint AS position
          FROM public.activity_images WHERE activity_id=$2) ordered
        WHERE i.id=ordered.id`, [imageId, activityId]);
      return this.rows(client, activityId);
    });
  }
  async findKey(key: string) {
    const result = await this.pool.query<{ key: string }>(`SELECT CASE WHEN i.storage_key=$1 THEN i.storage_key ELSE i.thumb_key END AS key
      FROM public.activity_images i JOIN public.activities a ON a.id=i.activity_id
      WHERE (i.storage_key=$1 OR i.thumb_key=$1) AND a.deleted_at IS NULL`, [key]);
    return result.rows[0]?.key ?? null;
  }
}
