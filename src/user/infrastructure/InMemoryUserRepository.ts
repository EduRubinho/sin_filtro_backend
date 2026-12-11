import type { ProfileInput } from '../domain/UserProfile.ts';
import { AuthError } from '../domain/AuthError.ts';
import { User } from '../domain/User.ts';
import type { UserEmail } from '../domain/UserEmail.ts';
import type { UserId } from '../domain/UserId.ts';
import type { UserRepository, UserChanges } from '../domain/UserRepository.ts';
import type { UserPasswordHash } from '../domain/UserPasswordHash.ts';
import { UserAlreadyExistsError } from '../domain/UserAlreadyExistsError.ts';

export class InMemoryUserRepository implements UserRepository {
  private readonly users: Map<string, User>;
  private nextId = 1n;

  constructor(users: Iterable<User> = []) {
    this.users = new Map();
    const emails = new Set<string>();
    for (const user of users) {
      const email = user.email.toLookupValue();
      if (this.users.has(user.id.value) || emails.has(email)) {
        throw new Error('Usuario duplicado en el repositorio en memoria.');
      }
      this.users.set(user.id.value, user);
      emails.add(email);
      const id = BigInt(user.id.value);
      if (id >= this.nextId) this.nextId = id + 1n;
    }
  }

  async updateProfile(id: UserId, profile: ProfileInput): Promise<User | null> {
    const current = this.users.get(id.value);
    if (!current) return null;
    if (current.status !== 'active') throw new AuthError('UNAUTHORIZED');
    if (current.role.value !== 'user') throw new AuthError('FORBIDDEN');
    const user = User.fromPrimitives({ id: id.value, email: current.email.value,
      passwordHash: current.passwordHash.value, createdAt: current.createdAt.value,
      role: current.role.value, status: current.status, ...profile, avatarKey: current.avatarKey, onboardingCompletedAt: new Date() });
    this.users.set(id.value, user);
    return user;
  }

  async findByEmail(email: UserEmail): Promise<User | null> {
    for (const user of this.users.values()) {
      if (user.email.toLookupValue() === email.toLookupValue()) return user;
    }
    return null;
  }

  async findById(id: UserId): Promise<User | null> {
    return this.users.get(id.value) ?? null;
  }

  async findAll(limit: number, offset: number): Promise<User[]> {
    return [...this.users.values()].filter(user => user.role.value === 'user')
      .sort((a, b) => BigInt(a.id.value) < BigInt(b.id.value) ? -1 : 1)
      .slice(offset, offset + limit);
  }

  async create(email: UserEmail, passwordHash: UserPasswordHash): Promise<User> {
    this.ensureUniqueEmail(email);
    const user = User.fromPrimitives({
      id: String(this.nextId), email: email.toLookupValue(), passwordHash: passwordHash.value,
      createdAt: new Date(),
    });
    this.nextId += 1n;
    this.users.set(user.id.value, user);
    return user;
  }

  async update(id: UserId, changes: UserChanges): Promise<User | null> {
    const current = this.users.get(id.value);
    if (!current || current.role.value !== 'user') return null;
    if (changes.email) this.ensureUniqueEmail(changes.email, id.value);
    const user = User.fromPrimitives({
      id: id.value, email: changes.email?.toLookupValue() ?? current.email.value,
      passwordHash: changes.passwordHash?.value ?? current.passwordHash.value,
      createdAt: current.createdAt.value, role: current.role.value, status: current.status,
      displayName: current.profile.displayName, bio: current.profile.bio, avatarKey: current.avatarKey,
      onboardingCompletedAt: current.profile.completed ? new Date() : null,
    });
    this.users.set(id.value, user);
    return user;
  }

  async setAvatar(id: UserId, key: string | null) {
    const current = this.users.get(id.value);
    if (!current) return null;
    if (current.status !== 'active') throw new AuthError('UNAUTHORIZED');
    if (current.role.value !== 'user') throw new AuthError('FORBIDDEN');
    const user = User.fromPrimitives({ id: id.value, email: current.email.value, passwordHash: current.passwordHash.value,
      createdAt: current.createdAt.value, role: current.role.value, status: current.status,
      displayName: current.profile.displayName, bio: current.profile.bio, avatarKey: key,
      onboardingCompletedAt: current.profile.completed ? new Date() : null });
    this.users.set(id.value, user);
    return { user, previous: current.avatarKey };
  }

  async hasAvatar(key: string) {
    return [...this.users.values()].some(user => user.avatarKey === key && user.status === 'active');
  }

  async delete(id: UserId): Promise<boolean> {
    if (this.users.get(id.value)?.role.value !== 'user') return false;
    return this.users.delete(id.value);
  }

  private ensureUniqueEmail(email: UserEmail, exceptId?: string): void {
    for (const user of this.users.values()) {
      if (user.id.value !== exceptId && user.email.toLookupValue() === email.toLookupValue()) {
        throw new UserAlreadyExistsError();
      }
    }
  }
}
