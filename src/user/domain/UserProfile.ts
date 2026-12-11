import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';
export interface ProfileInput { displayName: string; bio: string }
export interface Profile extends Omit<ProfileInput, 'displayName'> { displayName: string | null; avatarUrl: string | null; completed: boolean }

export function validateProfile(input: unknown): ProfileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['displayName', 'bio'].includes(key))) {
    throw new InvalidArgumentError('Envía únicamente nombre y biografía.');
  }
  const { displayName, bio } = input as Record<string, unknown>;
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 80) {
    throw new InvalidArgumentError('El nombre debe tener entre 1 y 80 caracteres.');
  }
  if (typeof bio !== 'string' || bio.trim().length > 500) {
    throw new InvalidArgumentError('La biografía admite hasta 500 caracteres.');
  }
  return { displayName: displayName.trim(), bio: bio.trim() };
}
