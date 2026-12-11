import type { Pool, PoolClient } from 'pg';
import { ConflictError } from '../../shared/domain/ConflictError.ts';
import { AuthError } from '../../user/domain/AuthError.ts';
import { EventNotFoundError } from '../domain/Event.ts';
import type { OrganizerReview, PendingReview, ReviewInput, ReviewPage, ReviewRepository } from '../domain/Review.ts';
import { activityImageUrl } from '../domain/ActivityImage.ts';
import { primaryThumb } from './PostgresEventRepository.ts';
import { avatarUrl } from '../../user/domain/UserAvatar.ts';

type Row = Omit<OrganizerReview, 'createdAt' | 'reviewer'> & { createdAt: Date; reviewerId: string; reviewerName: string; reviewerAvatar: string | null };
const select = `SELECT r.activity_id::text AS "activityId", a.title AS "activityTitle", r.rating, r.comment, r.created_at AS "createdAt",
  u.id::text AS "reviewerId", COALESCE(NULLIF(BTRIM(u.display_name),''), 'Usuario') AS "reviewerName",
  u.avatar_storage_key AS "reviewerAvatar"
  FROM public.organizer_reviews r JOIN public.activities a ON a.id=r.activity_id JOIN public.users u ON u.id=r.reviewer_id`;
const review = ({ reviewerId, reviewerName, reviewerAvatar, createdAt, ...row }: Row): OrganizerReview =>
  ({ ...row, createdAt: createdAt.toISOString(), reviewer: { id: reviewerId, displayName: reviewerName, avatarUrl: avatarUrl(reviewerAvatar) } });

export class PostgresReviewRepository implements ReviewRepository {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  save(activityId: string, reviewerId: string, input: ReviewInput) {
    return this.transaction(async client => {
      await client.query(`UPDATE public.activities SET status='completed', completed_at=ends_at, updated_at=clock_timestamp()
        WHERE id=$1 AND status='published' AND deleted_at IS NULL AND ends_at<=clock_timestamp()`, [activityId]);
      const activity = await client.query<{ organizerId: string; status: string }>(`SELECT organizer_id::text AS "organizerId", status
        FROM public.activities WHERE id=$1 AND deleted_at IS NULL FOR SHARE`, [activityId]);
      const row = activity.rows[0];
      if (!row || row.status === 'draft') throw new EventNotFoundError();
      if (row.organizerId === reviewerId) throw new ConflictError('El organizador no puede valorarse a sí mismo.');
      if (row.status === 'cancelled') throw new ConflictError('Las actividades canceladas no admiten valoraciones.');
      if (row.status !== 'completed') throw new ConflictError('Podrás valorar al organizador cuando la actividad finalice.');
      const attended = await client.query(`SELECT 1 FROM public.activity_participants p JOIN public.users u ON u.id=p.user_id
        WHERE p.activity_id=$1 AND p.user_id=$2 AND p.status<>'removed' AND u.status='active'
          AND p.attendance_validated_at IS NOT NULL AND p.attendance_revoked_at IS NULL FOR SHARE OF p`, [activityId, reviewerId]);
      if (!attended.rowCount) throw new AuthError('FORBIDDEN');
      // Una valoración por asistente y actividad; volver a enviarla la actualiza.
      await client.query(`INSERT INTO public.organizer_reviews (activity_id, reviewer_id, organizer_id, rating, comment)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (activity_id, reviewer_id) DO UPDATE SET rating=EXCLUDED.rating, comment=EXCLUDED.comment`,
        [activityId, reviewerId, row.organizerId, input.rating, input.comment]);
      return review((await client.query<Row>(`${select} WHERE r.activity_id=$1 AND r.reviewer_id=$2`, [activityId, reviewerId])).rows[0]);
    });
  }
  async forOrganizer(organizerId: string, offset: number, limit: number): Promise<ReviewPage | null> {
    const user = await this.pool.query(`SELECT 1 FROM public.users WHERE id=$1 AND role='user' AND status='active'`, [organizerId]);
    if (!user.rowCount) return null;
    // El promedio incluye las valoraciones de 0 estrellas.
    const summary = await this.pool.query<{ average: string | null; count: number }>(`SELECT round(avg(r.rating)::numeric, 1)::text AS average, count(*)::int AS count
      FROM public.organizer_reviews r JOIN public.activities a ON a.id=r.activity_id WHERE r.organizer_id=$1 AND a.deleted_at IS NULL`, [organizerId]);
    const rows = await this.pool.query<Row>(`${select} WHERE r.organizer_id=$1 AND a.deleted_at IS NULL
      ORDER BY r.created_at DESC, r.activity_id DESC, r.reviewer_id DESC LIMIT $2 OFFSET $3`, [organizerId, limit + 1, offset]);
    const { average, count } = summary.rows[0];
    return { summary: { average: average === null ? null : Number(average), count }, reviews: rows.rows.slice(0, limit).map(review), hasMore: rows.rows.length > limit };
  }
  async pending(reviewerId: string, limit: number): Promise<PendingReview[]> {
    await this.pool.query(`UPDATE public.activities SET status='completed', completed_at=ends_at, updated_at=clock_timestamp()
      WHERE status='published' AND deleted_at IS NULL AND ends_at<=clock_timestamp()`);
    // Mismas reglas que save(): asistencia validada sin revocar, finalizada y sin valoración previa.
    const result = await this.pool.query<Omit<PendingReview, 'thumbUrl' | 'endsAt' | 'organizer'> & {
      thumbKey: string | null; endsAt: Date; organizerId: string; organizerName: string }>(`
      SELECT a.id::text AS "activityId", a.title, ${primaryThumb('a')} AS "thumbKey", a.ends_at AS "endsAt",
        o.id::text AS "organizerId", COALESCE(NULLIF(BTRIM(o.display_name),''), 'Usuario') AS "organizerName"
      FROM public.activity_participants p
      JOIN public.activities a ON a.id=p.activity_id
      JOIN public.users o ON o.id=a.organizer_id
      WHERE p.user_id=$1 AND p.status<>'removed' AND p.attendance_validated_at IS NOT NULL AND p.attendance_revoked_at IS NULL
        AND a.organizer_id<>$1 AND a.status='completed' AND a.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.organizer_reviews r WHERE r.activity_id=a.id AND r.reviewer_id=$1)
      ORDER BY a.ends_at DESC, a.id DESC LIMIT $2`, [reviewerId, limit]);
    return result.rows.map(({ thumbKey, endsAt, organizerId, organizerName, ...row }) => ({ ...row,
      thumbUrl: thumbKey ? activityImageUrl(thumbKey) : null, endsAt: endsAt.toISOString(),
      organizer: { id: organizerId, displayName: organizerName } }));
  }
}
