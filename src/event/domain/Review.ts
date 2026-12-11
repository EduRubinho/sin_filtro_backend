import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';

/** Valoración de 0 a 5 estrellas de un asistente validado sobre el organizador de una actividad finalizada. */
export interface ReviewInput { rating: number; comment: string | null }
export interface OrganizerReview {
  activityId: string; activityTitle: string; rating: number; comment: string | null; createdAt: string;
  reviewer: { id: string; displayName: string; avatarUrl: string | null };
}
export interface ReviewSummary { average: number | null; count: number }
/** Actividad finalizada a la que el usuario asistió y cuyo organizador aún no valoró. */
export interface PendingReview {
  activityId: string; title: string; thumbUrl: string | null; endsAt: string;
  organizer: { id: string; displayName: string };
}
export interface ReviewPage { summary: ReviewSummary; reviews: OrganizerReview[]; hasMore: boolean }
export interface ReviewRepository {
  /** Revalida asistencia, estado y autoría dentro de la transacción antes de guardar. */
  save(activityId: string, reviewerId: string, input: ReviewInput): Promise<OrganizerReview>;
  forOrganizer(organizerId: string, offset: number, limit: number): Promise<ReviewPage | null>;
  pending(reviewerId: string, limit: number): Promise<PendingReview[]>;
}
export const REVIEW_PAGE_SIZE = 20;
export const PENDING_REVIEWS_LIMIT = 50;

export function reviewInput(input: unknown): ReviewInput {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    Object.keys(input).some(key => !['rating', 'comment'].includes(key)) || !('rating' in input)) {
    throw new InvalidArgumentError('Envía rating (0 a 5) y, opcionalmente, comment.');
  }
  const { rating, comment = null } = input as Record<string, unknown>;
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 0 || rating > 5) {
    throw new InvalidArgumentError('La valoración debe ser un número entero de 0 a 5 estrellas.');
  }
  if (comment !== null && (typeof comment !== 'string' || comment.trim().length > 500)) {
    throw new InvalidArgumentError('El comentario admite hasta 500 caracteres.');
  }
  return { rating, comment: typeof comment === 'string' && comment.trim() ? comment.trim() : null };
}

export function reviewOffset(value: unknown = '0'): number {
  if (typeof value !== 'string' || !/^\d{1,9}$/.test(value)) throw new InvalidArgumentError('offset debe ser un entero no negativo.');
  return Number(value);
}
