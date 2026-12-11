import { ConflictError } from '../../shared/domain/ConflictError.ts';
import type { ProfileInput } from '../domain/UserProfile.ts';
import { AuthError } from '../domain/AuthError.ts';
import type { Pool } from 'pg';
import { User, type UserRecord } from '../domain/User.ts';
import type { UserRepository, UserChanges } from '../domain/UserRepository.ts';
import type { UserEmail } from '../domain/UserEmail.ts';
import type { UserId } from '../domain/UserId.ts';
import type { UserPasswordHash } from '../domain/UserPasswordHash.ts';
import { UserAlreadyExistsError } from '../domain/UserAlreadyExistsError.ts';

// Esquema de usuarios y perfil: docs/database/schema.sql.
const USER_FIELDS = '"id"::text AS id, "email", "password_hash" AS "passwordHash", "created_at" AS "createdAt", "role", "status", "display_name" AS "displayName", "bio", "avatar_storage_key" AS "avatarKey", "onboarding_completed_at" AS "onboardingCompletedAt"';

function userFromRow(row: UserRecord): User {
  try {
    return User.fromPrimitives(row);
  } catch (cause) {
    throw new Error('Datos de usuario inválidos en PostgreSQL.', { cause });
  }
}

export class PostgresUserRepository implements UserRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async updateProfile(id: UserId, profile: ProfileInput): Promise<User | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query('SELECT role, status FROM public.users WHERE id = $1 FOR UPDATE', [id.value]);
      if (!current.rows[0]) { await client.query('ROLLBACK'); return null; }
      if (current.rows[0].status !== 'active') throw new AuthError('UNAUTHORIZED');
      if (current.rows[0].role !== 'user') throw new AuthError('FORBIDDEN');
      await client.query(`UPDATE public.users SET display_name = $2, bio = $3,
        onboarding_completed_at = COALESCE(onboarding_completed_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [id.value, profile.displayName, profile.bio]);
      const result = await client.query<UserRecord>(`SELECT ${USER_FIELDS} FROM public.users WHERE id = $1`, [id.value]);
      const user = userFromRow(result.rows[0]);
      await client.query('COMMIT');
      return user;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async setAvatar(id: UserId, key: string | null) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query<{ role: string; status: string; previous: string | null }>(
        'SELECT role, status, avatar_storage_key AS previous FROM public.users WHERE id = $1 FOR UPDATE', [id.value]);
      if (!current.rows[0]) { await client.query('ROLLBACK'); return null; }
      if (current.rows[0].status !== 'active') throw new AuthError('UNAUTHORIZED');
      if (current.rows[0].role !== 'user') throw new AuthError('FORBIDDEN');
      const result = await client.query<UserRecord>(`UPDATE public.users SET avatar_storage_key = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 RETURNING ${USER_FIELDS}`, [id.value, key]);
      await client.query('COMMIT');
      return { user: userFromRow(result.rows[0]), previous: current.rows[0].previous };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async hasAvatar(key: string) {
    const result = await this.pool.query(`SELECT 1 FROM public.users WHERE avatar_storage_key = $1 AND status = 'active' LIMIT 1`, [key]);
    return result.rows.length > 0;
  }

  async findByEmail(email: UserEmail): Promise<User | null> {
    const result = await this.pool.query<UserRecord>(
      `SELECT ${USER_FIELDS} FROM "public"."users" WHERE lower("email") = $1 LIMIT 2`,
      [email.toLookupValue()],
    );
    if (result.rows.length > 1) throw new Error('Correo duplicado en la tabla de usuarios.');
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  async findById(id: UserId): Promise<User | null> {
    const result = await this.pool.query<UserRecord>(
      `SELECT ${USER_FIELDS} FROM "public"."users" WHERE "id" = $1`, [id.value],
    );
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  async findAll(limit: number, offset: number): Promise<User[]> {
    const result = await this.pool.query<UserRecord>(
      `SELECT ${USER_FIELDS} FROM "public"."users" WHERE "role" = 'user' ORDER BY "id" ASC LIMIT $1 OFFSET $2`, [limit, offset],
    );
    return result.rows.map(userFromRow);
  }

  async create(email: UserEmail, passwordHash: UserPasswordHash): Promise<User> {
    try {
      const result = await this.pool.query<UserRecord>(
        `INSERT INTO "public"."users" ("email", "password_hash", "role") VALUES ($1, $2, 'user') RETURNING ${USER_FIELDS}`,
        [email.toLookupValue(), passwordHash.value],
      );
      return userFromRow(result.rows[0]);
    } catch (error) {
      this.rethrowWriteError(error);
    }
  }

  async update(id: UserId, changes: UserChanges): Promise<User | null> {
    const assignments: string[] = [];
    const values: string[] = [];
    if (changes.email) {
      values.push(changes.email.toLookupValue());
      assignments.push(`"email" = $${values.length}`);
    }
    if (changes.passwordHash) {
      values.push(changes.passwordHash.value);
      assignments.push(`"password_hash" = $${values.length}`);
    }
    if (assignments.length === 0) return this.findById(id);
    values.push(id.value);
    try {
      const result = await this.pool.query<UserRecord>(
        `UPDATE "public"."users" SET ${assignments.join(', ')} WHERE "id" = $${values.length} AND "role" = 'user' RETURNING ${USER_FIELDS}`,
        values,
      );
      return result.rows[0] ? userFromRow(result.rows[0]) : null;
    } catch (error) {
      this.rethrowWriteError(error);
    }
  }

  async delete(id: UserId): Promise<boolean> {
    try {
      const result = await this.pool.query(`DELETE FROM "public"."users" WHERE "id" = $1 AND "role" = 'user'`, [id.value]);
      return result.rowCount === 1;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23503') {
        throw new ConflictError('No se puede eliminar un usuario relacionado con eventos u otros registros.');
      }
      throw error;
    }
  }

  private rethrowWriteError(error: unknown): never {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      throw new UserAlreadyExistsError();
    }
    throw error;
  }
}
