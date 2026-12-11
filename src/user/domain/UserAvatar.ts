import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';

/** Foto de perfil: JPEG cuadrado guardado en el mismo almacenamiento privado que las fotos. */
const AVATAR_KEY = /^[a-f0-9-]{36}\.jpg$/;
export const MAX_AVATAR_BYTES = 8 * 1024 * 1024;

export interface AvatarProcessor { avatar(data: Buffer): Promise<Buffer> }

export function avatarUrl(key: string | null | undefined) { return key ? `/avatars/${key}` : null; }

export function avatarKey(value: unknown): string {
  if (typeof value !== 'string' || !AVATAR_KEY.test(value)) throw new InvalidArgumentError('Foto de perfil inválida.');
  return value;
}
