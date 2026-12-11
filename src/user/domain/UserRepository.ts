import type { ProfileInput } from './UserProfile.ts';
import type { User } from './User.ts';
import type { UserEmail } from './UserEmail.ts';
import type { UserId } from './UserId.ts';
import type { UserPasswordHash } from './UserPasswordHash.ts';

export interface UserChanges {
  email?: UserEmail;
  passwordHash?: UserPasswordHash;
}

export interface UserRepository {
  updateProfile(id: UserId, profile: ProfileInput): Promise<User | null>;
  /** Cambia la foto (null la quita) y devuelve la clave anterior para borrarla del almacenamiento. */
  setAvatar(id: UserId, key: string | null): Promise<{ user: User; previous: string | null } | null>;
  /** true si la clave es la foto vigente de una cuenta activa. */
  hasAvatar(key: string): Promise<boolean>;
  findAll(limit: number, offset: number): Promise<User[]>;
  findByEmail(email: UserEmail): Promise<User | null>;
  findById(id: UserId): Promise<User | null>;
  create(email: UserEmail, passwordHash: UserPasswordHash): Promise<User>;
  update(id: UserId, changes: UserChanges): Promise<User | null>;
  delete(id: UserId): Promise<boolean>;
}
