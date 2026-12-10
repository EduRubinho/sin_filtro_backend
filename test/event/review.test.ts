import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewInput, reviewOffset } from '../../src/event/domain/Review.ts';
test('la reseña admite de 0 a 5 estrellas enteras y un comentario opcional', () => {
  assert.deepEqual(reviewInput({ rating: 0 }), { rating: 0, comment: null });
  assert.deepEqual(reviewInput({ rating: 5, comment: '  Muy bien  ' }), { rating: 5, comment: 'Muy bien' });
  assert.deepEqual(reviewInput({ rating: 3, comment: '   ' }), { rating: 3, comment: null });
  for (const body of [null, [], {}, { rating: -1 }, { rating: 6 }, { rating: 2.5 }, { rating: '4' }, { rating: 4, comment: 'x'.repeat(501) },
    { rating: 4, comment: 3 }, { rating: 4, reviewerId: '9' }]) {
    assert.throws(() => reviewInput(body), { code: 'INVALID_INPUT' }, JSON.stringify(body));
  }
  assert.equal(reviewOffset('20'), 20);
  assert.throws(() => reviewOffset('-1'), { code: 'INVALID_INPUT' });
});
