import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServiceContainer } from '../../../src/shared/infrastructure/ServiceContainer.ts';
import { memorySessions } from '../../../src/user/infrastructure/InMemorySessionRepository.ts';
import { InMemoryUserRepository } from '../../../src/user/infrastructure/InMemoryUserRepository.ts';
import { User } from '../../../src/user/domain/User.ts';
import { passwords, user } from '../../support/auth-fixture.ts';

function setup() {
  const files = new Map<string, Buffer>();
  const storage = {
    async write(key: string, data: Buffer) { files.set(key, data); },
    async read(key: string) { const data = files.get(key); if (!data) throw new Error('missing'); return data; },
    async remove(key: string) { files.delete(key); },
  };
  const images = { async avatar(data: Buffer) { return Buffer.concat([Buffer.from('avatar:'), data]); } };
  const repo = new InMemoryUserRepository([User.fromPrimitives({ ...user, displayName: 'Edu', onboardingCompletedAt: new Date() })]);
  const auth = new ServiceContainer(repo, passwords, memorySessions(), { storage, images });
  return { auth, files };
}

test('sube, reemplaza y quita la foto de perfil sin dejar archivos viejos', async () => {
  const { auth, files } = setup();
  const { token } = await auth.user.login.execute({ email: user.email, password: ' contraseña de prueba ' });
  const avatar = auth.user.avatar!;

  const first = await avatar.upload(token, Buffer.from('uno'));
  assert.match(first.profile.avatarUrl ?? '', /^\/avatars\/[a-f0-9-]{36}\.jpg$/);
  const firstKey = first.profile.avatarUrl!.slice('/avatars/'.length);
  assert.equal((await avatar.content(firstKey)).toString(), 'avatar:uno');

  const second = await avatar.upload(token, Buffer.from('dos'));
  assert.notEqual(second.profile.avatarUrl, first.profile.avatarUrl);
  assert.equal(files.size, 1);
  await assert.rejects(avatar.content(firstKey), { code: 'USER_NOT_FOUND' });
  assert.equal((await auth.user.getPublicProfile.execute('1')).avatarUrl, second.profile.avatarUrl);

  const removed = await avatar.remove(token);
  assert.equal(removed.profile.avatarUrl, null);
  assert.equal(files.size, 0);
});

test('rechaza cuerpos vacíos, claves inválidas y peticiones sin sesión', async () => {
  const { auth } = setup();
  const avatar = auth.user.avatar!;
  const { token } = await auth.user.login.execute({ email: user.email, password: ' contraseña de prueba ' });
  await assert.rejects(avatar.upload(token, Buffer.alloc(0)), { code: 'INVALID_INPUT' });
  await assert.rejects(avatar.upload(token, 'texto'), { code: 'INVALID_INPUT' });
  await assert.rejects(avatar.content('../secreto.jpg'), { code: 'INVALID_INPUT' });
  await assert.rejects(avatar.upload('token-invalido', Buffer.from('x')), { code: 'UNAUTHORIZED' });
});
