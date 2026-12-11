import { json, raw, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { ExpressUserController, type UserUseCases } from './ExpressUserController.ts';

export function ExpressUserRouter(users: UserUseCases): Router {
  const router = Router();
  const controller = new ExpressUserController(users);
  router.use('/auth/login', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Demasiados intentos. Vuelve a intentar en 15 minutos.' } },
  }));
  router.use('/auth/register', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Demasiados intentos. Vuelve a intentar en 15 minutos.' } },
  }));
  router.get('/avatars/:key', controller.avatarContent);
  router.use('/auth/profile/avatar', rateLimit({ windowMs: 15 * 60 * 1000, limit: 20,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Demasiados cambios de foto. Vuelve a intentar en 15 minutos.' } },
  }));
  router.put('/auth/profile/avatar', raw({ type: 'image/jpeg', limit: '8mb' }), controller.uploadAvatar);
  router.delete('/auth/profile/avatar', controller.removeAvatar);
  router.use(json({ limit: '8kb' }));
  router.post('/auth/register', controller.register);
  router.patch('/auth/profile', controller.updateProfile);
  router.post('/auth/login', controller.login);
  router.get('/auth/me', controller.me);
  router.get('/profiles/:id', controller.publicProfile);
  router.post('/auth/logout', controller.logout);
  // Gestión administrativa disponible en todos los entornos.
  router.use('/users', controller.requireAdmin);
  router.get('/users', controller.getAll);
  router.get('/users/:id', controller.getOneById);
  router.post('/users', controller.create);
  router.patch('/users/:id', controller.edit);
  router.delete('/users/:id', controller.delete);
  return router;
}
