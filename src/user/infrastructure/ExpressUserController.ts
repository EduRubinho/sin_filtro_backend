import { UserGetPublicProfile } from '../application/UserGetPublicProfile.ts';
import type { UserRegister } from '../application/UserRegister.ts';
import type { UserUpdateProfile } from '../application/UserUpdateProfile.ts';
import type { Request, RequestHandler } from 'express';
import type { UserLogin } from '../application/UserLogin.ts';
import type { UserGetCurrent } from '../application/UserGetCurrent.ts';
import type { UserLogout } from '../application/UserLogout.ts';
import type { UserCreate } from '../application/UserCreate.ts';
import type { UserGetAll } from '../application/UserGetAll.ts';
import type { UserGetOneById } from '../application/UserGetOneById.ts';
import type { UserEdit } from '../application/UserEdit.ts';
import type { UserDelete } from '../application/UserDelete.ts';
import type { UserAvatarManage } from '../application/UserAvatarManage.ts';
import { AuthError } from '../domain/AuthError.ts';

function bearer(req: Request): string {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (!match) throw new AuthError('UNAUTHORIZED');
  return match[1];
}

export interface UserUseCases {
  register: UserRegister;
  updateProfile: UserUpdateProfile;
  login: UserLogin;
  getCurrent: UserGetCurrent;
  logout: UserLogout;
  create: UserCreate;
  getAll: UserGetAll;
  getOneById: UserGetOneById;
  getPublicProfile: UserGetPublicProfile;
  edit: UserEdit;
  delete: UserDelete;
  avatar?: UserAvatarManage;
}

export class ExpressUserController {
  readonly register: RequestHandler;
  readonly updateProfile: RequestHandler;
  readonly uploadAvatar: RequestHandler;
  readonly removeAvatar: RequestHandler;
  readonly avatarContent: RequestHandler;
  readonly requireAdmin: RequestHandler;
  readonly login: RequestHandler;
  readonly me: RequestHandler;
  readonly publicProfile: RequestHandler;
  readonly logout: RequestHandler;
  readonly create: RequestHandler;
  readonly getAll: RequestHandler;
  readonly getOneById: RequestHandler;
  readonly edit: RequestHandler;
  readonly delete: RequestHandler;

  constructor(users: UserUseCases) {
    this.register = async (req, res) => { res.status(201).json(await users.register.execute(req.body)); };
    this.updateProfile = async (req, res) => { res.json({ user: await users.updateProfile.execute(bearer(req), req.body) }); };
    this.uploadAvatar = async (req, res) => { res.json({ user: await avatar(users).upload(bearer(req), req.body) }); };
    this.removeAvatar = async (req, res) => { res.json({ user: await avatar(users).remove(bearer(req)) }); };
    this.avatarContent = async (req, res) => {
      const data = await avatar(users).content(req.params.key);
      // Cada foto nueva tiene otra clave, así que el archivo nunca cambia.
      res.set('Cache-Control', 'public, max-age=31536000, immutable').type('image/jpeg').send(data);
    };
    this.requireAdmin = async (req, _res, next) => {
      const user = await users.getCurrent.execute(bearer(req));
      if (user.role !== 'admin') throw new AuthError('FORBIDDEN');
      next();
    };
    this.login = async (req, res) => { res.json(await users.login.execute(req.body)); };
    this.publicProfile = async (req, res) => {
      await users.getCurrent.execute(bearer(req));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ profile: await users.getPublicProfile.execute(req.params.id) });
    };
    this.me = async (req, res) => { res.json({ user: await users.getCurrent.execute(bearer(req)) }); };
    this.logout = async (req, res) => {
      await users.logout.execute(bearer(req));
      res.status(204).end();
    };
    this.create = async (req, res) => {
      const user = await users.create.execute(req.body);
      res.location(`/users/${user.id}`).status(201).json({ user });
    };
    this.getAll = async (req, res) => {
      const limit = req.query.limit === undefined ? 50 : paginationNumber(req.query.limit);
      const offset = req.query.offset === undefined ? 0 : paginationNumber(req.query.offset);
      res.json({ users: await users.getAll.execute(limit, offset) });
    };
    this.getOneById = async (req, res) => { res.json({ user: await users.getOneById.execute(req.params.id) }); };
    this.edit = async (req, res) => { res.json({ user: await users.edit.execute(req.params.id, req.body) }); };
    this.delete = async (req, res) => {
      await users.delete.execute(req.params.id);
      res.status(204).end();
    };
  }
}

function avatar(users: UserUseCases): UserAvatarManage {
  if (!users.avatar) throw new Error('Fotos de perfil no configuradas.');
  return users.avatar;
}

function paginationNumber(value: unknown): number {
  return typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : NaN;
}
