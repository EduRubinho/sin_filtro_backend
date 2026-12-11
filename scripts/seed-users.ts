import { Client } from 'pg';
import { hashPassword } from '../src/user/infrastructure/ScryptPasswords.ts';

// Usuarios de prueba con el perfil ya completado (entran directo al mapa).
// Si el correo ya existe, actualiza su contraseña y perfil en vez de duplicarlo.
const users = [
  { email: 'edu@example.com', password: 'edusito123', displayName: 'Edusito', bio: 'Organizo planes al aire libre.' },
  { email: 'awa@example.com', password: 'edusito123', displayName: 'Awa', bio: 'Me apunto a todo.' },
];

if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL.');
const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
try {
  await client.connect();
  for (const user of users) {
    const result = await client.query(
      `INSERT INTO public.users (email, password_hash, display_name, bio, onboarding_completed_at)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
       ON CONFLICT ((LOWER(email))) DO UPDATE SET
         password_hash = EXCLUDED.password_hash, display_name = EXCLUDED.display_name, bio = EXCLUDED.bio,
         status = 'active', onboarding_completed_at = COALESCE(public.users.onboarding_completed_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
       RETURNING id, (xmax = 0) AS created`,
      [user.email.toLowerCase(), await hashPassword(user.password), user.displayName, user.bio],
    );
    console.log(`${result.rows[0].created ? 'Creado' : 'Actualizado'}: ${user.email} (id ${result.rows[0].id})`);
  }
} catch (error) {
  console.error('No se pudieron crear los usuarios:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally { await client.end(); }
