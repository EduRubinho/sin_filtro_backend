import { randomUUID } from 'node:crypto';
import type { PhotoStorage } from '../../album/domain/Album.ts';
import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';
import { authenticatedUser } from '../domain/AuthenticatedUser.ts';
import { AuthError } from '../domain/AuthError.ts';
import { avatarKey, MAX_AVATAR_BYTES, type AvatarProcessor } from '../domain/UserAvatar.ts';
import { UserNotFoundError } from '../domain/UserNotFoundError.ts';
import type { SessionRepository } from '../domain/SessionRepository.ts';
import type { UserRepository } from '../domain/UserRepository.ts';

/** Sube, quita y sirve la foto de perfil de la cuenta con sesión. */
export class UserAvatarManage {
  private readonly users: UserRepository;
  private readonly sessions: SessionRepository;
  private readonly storage: PhotoStorage;
  private readonly images: AvatarProcessor;
  constructor(users: UserRepository, sessions: SessionRepository, storage: PhotoStorage, images: AvatarProcessor) {
    this.users = users; this.sessions = sessions; this.storage = storage; this.images = images;
  }

  async upload(token: string, body: unknown) {
    const current = await authenticatedUser(this.users, this.sessions, token);
    if (current.role.value !== 'user') throw new AuthError('FORBIDDEN');
    if (!Buffer.isBuffer(body) || !body.length || body.length > MAX_AVATAR_BYTES) throw new InvalidArgumentError('Envía una imagen JPEG de hasta 8 MB.');
    const data = await this.images.avatar(body);
    const key = `${randomUUID()}.jpg`;
    await this.storage.write(key, data);
    let changed;
    try { changed = await this.users.setAvatar(current.id, key); }
    catch (error) { await this.discard(key); throw error; }
    if (!changed) { await this.discard(key); throw new AuthError('UNAUTHORIZED'); }
    if (changed.previous) await this.discard(changed.previous);
    return changed.user.toAuth();
  }

  async remove(token: string) {
    const current = await authenticatedUser(this.users, this.sessions, token);
    if (current.role.value !== 'user') throw new AuthError('FORBIDDEN');
    const changed = await this.users.setAvatar(current.id, null);
    if (!changed) throw new AuthError('UNAUTHORIZED');
    if (changed.previous) await this.discard(changed.previous);
    return changed.user.toAuth();
  }

  async content(value: unknown) {
    const key = avatarKey(value);
    if (!await this.users.hasAvatar(key)) throw new UserNotFoundError();
    return this.storage.read(key);
  }

  // Un fallo al borrar deja un archivo huérfano, nunca una foto rota.
  private async discard(key: string) {
    await this.storage.remove(key).catch(() => console.error('Foto de perfil pendiente de limpieza.'));
  }
}
