import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { createPhotoStorage } from '../../src/album/infrastructure/createPhotoStorage.ts';

afterEach(() => mock.restoreAll());

const env = { SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_x', SUPABASE_STORAGE_BUCKET: 'activity-photos-dev' };
const key = '11111111-1111-1111-1111-111111111111.jpg';

async function uploadedPath(vars: NodeJS.ProcessEnv, kind: 'photos' | 'avatars') {
  const fetch = mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
  await createPhotoStorage(vars, kind).write(key, Buffer.from('x'));
  return new URL(String(fetch.mock.calls[0].arguments[0])).pathname;
}

test('fotos y avatares usan su propio bucket; sin SUPABASE_AVATAR_BUCKET comparten el de fotos', async () => {
  assert.equal(await uploadedPath(env, 'photos'), `/storage/v1/object/activity-photos-dev/${key}`);
  assert.equal(await uploadedPath({ ...env, SUPABASE_AVATAR_BUCKET: 'avatars-dev' }, 'avatars'), `/storage/v1/object/avatars-dev/${key}`);
  assert.equal(await uploadedPath(env, 'avatars'), `/storage/v1/object/activity-photos-dev/${key}`);
});
