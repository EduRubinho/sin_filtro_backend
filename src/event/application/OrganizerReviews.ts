import { EventNotFoundError, eventId } from '../domain/Event.ts';
import { PENDING_REVIEWS_LIMIT, REVIEW_PAGE_SIZE, reviewInput, reviewOffset, type ReviewRepository } from '../domain/Review.ts';

export class OrganizerReviews {
  private readonly reviews: ReviewRepository;
  constructor(reviews: ReviewRepository) { this.reviews = reviews; }
  save(activityId: unknown, reviewerId: string, input: unknown) {
    return this.reviews.save(eventId(activityId), eventId(reviewerId), reviewInput(input));
  }
  async forOrganizer(organizerId: unknown, offset?: unknown) {
    const page = await this.reviews.forOrganizer(eventId(organizerId), reviewOffset(offset), REVIEW_PAGE_SIZE);
    if (!page) throw new EventNotFoundError();
    return page;
  }
  async pending(reviewerId: string) {
    return { pending: await this.reviews.pending(eventId(reviewerId), PENDING_REVIEWS_LIMIT) };
  }
}
