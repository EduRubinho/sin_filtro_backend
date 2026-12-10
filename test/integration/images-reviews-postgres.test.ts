import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import sharp from 'sharp';
import { LocalPhotoStorage, SharpImages } from '../../src/album/infrastructure/LocalPhotoStorage.ts';
import { ActivityImages } from '../../src/event/application/ActivityImages.ts';
import { OrganizerReviews } from '../../src/event/application/OrganizerReviews.ts';
import { PostgresActivityImageRepository } from '../../src/event/infrastructure/PostgresActivityImageRepository.ts';
import { PostgresReviewRepository } from '../../src/event/infrastructure/PostgresReviewRepository.ts';
import { PostgresEventRepository } from '../../src/event/infrastructure/PostgresEventRepository.ts';

// Base desechable: nunca escribe en la base de DATABASE_URL.
test('imágenes de presentación, miniaturas del mapa, chat no leído y reseñas del organizador', { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async () => {
  const name = `sinfiltro_reviews_test_${randomBytes(8).toString('hex')}`;
  const admin = new Client({ connectionString: process.env.DATABASE_URL }); const url = new URL(process.env.DATABASE_URL!); url.pathname = `/${name}`;
  const pool = new Pool({ connectionString: url.toString() }); const dir = await mkdtemp(join(tmpdir(), 'sinfiltro-images-')); let created = false;
  try {
    await admin.connect(); await admin.query(`CREATE DATABASE "${name}"`); created = true;
    await pool.query(await readFile(new URL('../../docs/database/schema.sql', import.meta.url), 'utf8'));
    await pool.query("INSERT INTO public.users(email,password_hash,display_name) VALUES('owner@t.com','h','Ana'),('valid@t.com','h','Beto'),('joined@t.com','h','Caro'),('out@t.com','h','Dani')");
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO public.activities(organizer_id,title,location_name,location,starts_at,ends_at,status) VALUES
        (1,'Terminada','Tacna',ST_SetSRID(ST_MakePoint(-70,-18),4326)::geography,now()-interval '2 hours',now()-interval '1 hour','published'),
        (1,'Próxima','Tacna',ST_SetSRID(ST_MakePoint(-70,-18),4326)::geography,now()+interval '1 hour',now()+interval '2 hours','published'),
        (1,'Cancelada','Tacna',ST_SetSRID(ST_MakePoint(-70,-18),4326)::geography,now()-interval '2 hours',now()-interval '1 hour','cancelled')`);
      await c.query('INSERT INTO public.activity_participants(activity_id,user_id) SELECT a.id,u.id FROM public.activities a CROSS JOIN generate_series(1,3) u(id)');
      await c.query(`INSERT INTO public.activity_checkin_codes(id,activity_id,issued_by,pin_hash,valid_from,expires_at)
        SELECT gen_random_uuid(),id,1,repeat('a',64),now()-interval '3 hours',now()-interval '2 hours' FROM public.activities`);
      await c.query(`UPDATE public.activity_participants p SET attendance_validated_at=now()-interval '90 minutes', attendance_code_id=k.id
        FROM public.activity_checkin_codes k WHERE k.activity_id=p.activity_id AND p.user_id IN (1,2)`);
      await c.query("INSERT INTO public.activity_messages(activity_id,sender_id,body) VALUES(2,1,'Hola'),(2,1,'¿Vienen?'),(2,2,'Sí')");
      await c.query('COMMIT');
    } finally { c.release(); }
    const events = new PostgresEventRepository(pool), reviews = new OrganizerReviews(new PostgresReviewRepository(pool));
    const images = new ActivityImages(new PostgresActivityImageRepository(pool), new LocalPhotoStorage(dir), new SharpImages());
    const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#123A31' } }).jpeg().toBuffer();

    // Imágenes: solo el organizador, idempotentes, principal en el mapa y separadas del álbum.
    await assert.rejects(images.upload('2', '2', 'upload-other-000000001', jpeg), { code: 'FORBIDDEN' });
    const first = await images.upload('2', '1', 'upload-first-000000001', jpeg);
    assert.deepEqual(await images.upload('2', '1', 'upload-first-000000001', jpeg), first);
    const second = await images.upload('2', '1', 'upload-second-00000001', jpeg);
    assert.equal((await images.makePrimary('2', second.id, '1'))[0].id, second.id);
    const thumb = await images.content(second.thumbUrl.split('/').pop());
    assert.equal((await sharp(thumb).metadata()).width, 240);
    const bounds = { south: -18.1, west: -70.1, north: -17.9, east: -69.9 };
    assert.equal((await events.findForMap({ phase: 'active', bounds })).activities[0].thumbUrl, second.thumbUrl);
    assert.equal((await events.findPlans('1')).organized.find(plan => plan.id === '2')?.thumbUrl, second.thumbUrl);
    await images.remove('2', second.id, '1');
    await assert.rejects(images.content(second.url.split('/').pop()), { code: 'EVENT_NOT_FOUND' });
    assert.equal((await events.findForMap({ phase: 'active', bounds })).activities[0].thumbUrl, first.thumbUrl);
    await assert.rejects(images.upload('3', '1', 'upload-closed-00000001', jpeg), { code: 'CONFLICT' });
    assert.equal((await pool.query('SELECT count(*)::int FROM public.album_photos')).rows[0].count, 0);

    // Chat: no leídos por persona en el detalle, y se reinician al leer.
    const detail = await events.findDetail('2', '3');
    assert.deepEqual(detail?.chat, { available: true, readOnly: false, unreadCount: 3 });
    assert.equal((await events.findDetail('2', '4'))?.chat.unreadCount, 0);
    assert.equal(detail?.images[0].id, first.id);
    await pool.query('UPDATE public.activity_participants SET last_read_at=now() WHERE activity_id=2 AND user_id=3');
    assert.equal((await events.findDetail('2', '3'))?.chat.unreadCount, 0);

    // Reseñas: solo asistentes validados, finalizada, no canceladas ni del organizador; el promedio cuenta el 0.
    assert.equal((await events.findDetail('1', '2'))?.review.canReview, true);
    assert.equal((await events.findDetail('1', '3'))?.review.canReview, false);
    assert.equal((await events.findDetail('1', '1'))?.review.canReview, false);
    await assert.rejects(reviews.save('1', '1', { rating: 5 }), { code: 'CONFLICT' });
    await assert.rejects(reviews.save('1', '3', { rating: 5 }), { code: 'FORBIDDEN' });
    await assert.rejects(reviews.save('1', '4', { rating: 5 }), { code: 'FORBIDDEN' });
    await assert.rejects(reviews.save('2', '2', { rating: 5 }), { code: 'CONFLICT' });
    await assert.rejects(reviews.save('3', '2', { rating: 5 }), { code: 'CONFLICT' });
    // Pendientes y planes muestran qué falta valorar sin entrar al detalle.
    assert.deepEqual((await reviews.pending('2')).pending.map(item => [item.activityId, item.organizer.id]), [['1', '1']]);
    assert.deepEqual((await reviews.pending('3')).pending, []);
    assert.deepEqual((await events.findPlans('2')).participating.find(plan => plan.id === '1')?.review, { canReview: true, mine: null });
    assert.equal((await events.findPlans('1')).organized.find(plan => plan.id === '1')?.review.canReview, false);
    assert.equal((await reviews.save('1', '2', { rating: 4, comment: 'Bien' })).rating, 4);
    assert.equal((await reviews.save('1', '2', { rating: 0 })).rating, 0); // una por asistente: se actualiza
    assert.deepEqual((await events.findDetail('1', '2'))?.review.mine, { rating: 0, comment: null });
    assert.deepEqual((await reviews.pending('2')).pending, []);
    assert.deepEqual((await events.findPlans('2')).participating.find(plan => plan.id === '1')?.review.mine, { rating: 0, comment: null });
    await pool.query(`INSERT INTO public.organizer_reviews(activity_id,reviewer_id,organizer_id,rating) VALUES(3,2,1,5)`);
    const page = await reviews.forOrganizer('1');
    assert.deepEqual(page.summary, { average: 2.5, count: 2 });
    assert.equal(page.reviews[0].reviewer.displayName, 'Beto');
    assert.deepEqual((await reviews.forOrganizer('2')).summary, { average: null, count: 0 });
    await assert.rejects(pool.query('INSERT INTO public.organizer_reviews(activity_id,reviewer_id,organizer_id,rating) VALUES(1,1,1,3)'), { code: '23514' });
  } finally {
    await pool.end(); if (created) await admin.query(`DROP DATABASE "${name}"`); await admin.end(); await rm(dir, { recursive: true, force: true });
  }
});
