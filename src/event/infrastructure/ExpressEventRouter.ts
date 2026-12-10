import { AuthError } from '../../user/domain/AuthError.ts';
import { json, raw, Router } from 'express';
import type { EventManagement } from '../application/EventManagement.ts';
import { ExpressUserController, type UserUseCases } from '../../user/infrastructure/ExpressUserController.ts';
import { rateLimit } from 'express-rate-limit';
import type { ActivityChat } from '../application/ActivityChat.ts';
import type { ChatRealtimePublisher } from './ActivityChatRealtime.ts';
import type { ActivityAttendance } from '../application/ActivityAttendance.ts';
import type { ActivityImages } from '../application/ActivityImages.ts';
import type { OrganizerReviews } from '../application/OrganizerReviews.ts';

export interface EventExtras { images?: ActivityImages; reviews?: OrganizerReviews }

export function ExpressEventRouter(events: EventManagement, users: UserUseCases, chats?: ActivityChat, realtime?: ChatRealtimePublisher, attendance?: ActivityAttendance, extras: EventExtras = {}): Router {
  const router = Router();
  const authenticated = async (authorization: string | undefined) => {
    const token = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
    if (!token) throw new AuthError('UNAUTHORIZED');
    return users.getCurrent.execute(token);
  };
  const regularUser = async (authorization: string | undefined) => {
    const user = await authenticated(authorization);
    if (user.role !== 'user') throw new AuthError('FORBIDDEN');
    return user;
  };
  // Lectura para cuentas autenticadas: nunca abre el CRUD administrativo a usuarios.
  router.get('/activities/map', async (req, res) => {
    const user = await authenticated(req.headers.authorization);
    res.set('Cache-Control', 'no-store').json(await events.map(req.query, user.id));
  });
  const { images, reviews } = extras;
  if (images) {
    // Imagen pública de presentación. La clave es aleatoria e inmutable: se puede cachear sin sesión.
    router.get('/activity-images/:key', async (req, res) => {
      const data = await images.content(req.params.key);
      res.set('Cache-Control', 'public, max-age=31536000, immutable').type('image/jpeg').send(data);
    });
    const uploadLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Demasiadas imágenes seguidas. Espera un minuto.' } } });
    router.post('/activities/:id/images', uploadLimiter, async (req, res, next) => {
      // Autoriza antes de leer el cuerpo binario.
      res.locals.userId = (await regularUser(req.headers.authorization)).id; next();
    }, raw({ type: 'image/jpeg', limit: '8mb' }), async (req, res) => {
      res.status(201).json({ image: await images.upload(req.params.id, res.locals.userId, req.headers['x-upload-id'], req.body) });
    });
    router.delete('/activities/:id/images/:imageId', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      await images.remove(req.params.id, req.params.imageId, user.id);
      res.status(204).end();
    });
    router.post('/activities/:id/images/:imageId/primary', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.json({ images: await images.makePrimary(req.params.id, req.params.imageId, user.id) });
    });
  }
  if (reviews) {
    router.get('/profiles/:id/reviews', async (req, res) => {
      await authenticated(req.headers.authorization);
      res.set('Cache-Control', 'no-store').json(await reviews.forOrganizer(req.params.id, req.query.offset));
    });
    // Actividades del usuario de la sesión que aún puede valorar.
    router.get('/reviews/pending', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.set('Cache-Control', 'no-store').json(await reviews.pending(user.id));
    });
  }
  router.use('/activities', json({ limit: '16kb' }));
  if (reviews) {
    router.put('/activities/:id/review', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.json({ review: await reviews.save(req.params.id, user.id, req.body) });
    });
  }
  if (attendance) {
    const pinLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Demasiadas solicitudes de asistencia. Espera 15 minutos.' } } });
    router.use('/activities/:id/attendance', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    router.get('/activities/:id/attendance', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.json(await attendance.info(req.params.id, user.id));
    });
    router.post('/activities/:id/attendance/pin', pinLimiter, async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.status(201).json(await attendance.issue(req.params.id, user.id));
    });
    router.delete('/activities/:id/attendance/pin', pinLimiter, async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      await attendance.revoke(req.params.id, user.id);
      res.status(204).end();
    });
    router.post('/activities/:id/attendance/validate', pinLimiter, async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.json(await attendance.validate(req.params.id, user.id, req.body));
    });
  }
  router.get('/activities/mine', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    res.json(await events.plans(user.id));
  });
  router.post('/activities', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    const event = await events.createPublished(user.id, req.body);
    res.location(`/activities/${event.id}`).status(201).json({ event });
  });
  router.get('/activities/:id', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    res.json({ activity: await events.detail(req.params.id, user.id) });
  });
  router.get('/activities/:id/participants', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    const participants = await events.participants(req.params.id, user.id);
    res.json({ participants, participantCount: participants.length });
  });
  if (chats) {
    router.get('/activities/:id/chat/messages', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      res.json(await chats.history(req.params.id, user.id, req.query));
    });
    router.post('/activities/:id/chat/messages', rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Estás enviando mensajes demasiado rápido.' } } }), async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      const message = await chats.send(req.params.id, user.id, req.body);
      void realtime?.broadcast(message).catch(() => console.error('No se pudo notificar un mensaje en tiempo real.'));
      res.status(201).json({ message });
    });
    router.post('/activities/:id/chat/read', async (req, res) => {
      const user = await regularUser(req.headers.authorization);
      await chats.markRead(req.params.id, user.id, req.body?.messageId);
      res.status(204).end();
    });
  }
  router.post('/activities/:id/join', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    res.json({ activity: await events.join(req.params.id, user.id) });
  });
  router.delete('/activities/:id/join', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    res.json({ activity: await events.leave(req.params.id, user.id) });
  });
  router.patch('/activities/:id', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    res.json({ activity: await events.updateOwned(req.params.id, user.id, req.body) });
  });
  router.post('/activities/:id/cancel', async (req, res) => {
    const user = await regularUser(req.headers.authorization);
    res.json({ activity: await events.cancelOwned(req.params.id, user.id) });
  });
  router.use('/events', new ExpressUserController(users).requireAdmin, json({ limit: '16kb' }));
  router.get('/events', async (req, res) => { res.json({ events: await events.list(req.query.limit, req.query.offset) }); });
  router.get('/events/:id', async (req, res) => { res.json({ event: await events.get(req.params.id) }); });
  router.post('/events', async (req, res) => {
    const event = await events.create(req.body);
    res.location(`/events/${event.id}`).status(201).json({ event });
  });
  router.patch('/events/:id', async (req, res) => { res.json({ event: await events.update(req.params.id, req.body) }); });
  router.delete('/events/:id', async (req, res) => { await events.delete(req.params.id); res.status(204).end(); });
  return router;
}
