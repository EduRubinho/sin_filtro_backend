import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { SharpImages } from '../../src/album/infrastructure/LocalPhotoStorage.ts';
import { activityImageUrl, storageKey, uploadId } from '../../src/event/domain/ActivityImage.ts';
test('imagen de presentación genera una miniatura pequeña y cuadrada para el mapa', async () => {
  const input = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#F27D64' } }).png().toBuffer();
  const result = await new SharpImages().presentation(input);
  assert.equal(result.width, 1600); assert.equal(result.height, 800);
  const thumb = await sharp(result.thumb).metadata();
  assert.equal(thumb.width, 240); assert.equal(thumb.height, 240); assert.equal(thumb.format, 'jpeg');
  assert.ok(result.thumb.length < 20_000);
});
test('claves y subidas de imágenes se validan antes de tocar el almacenamiento', () => {
  const key = '0f8fad5b-d9cb-469f-a165-70867728950e.jpg';
  assert.equal(storageKey(key), key);
  assert.equal(activityImageUrl(key), `/activity-images/${key}`);
  for (const value of ['../x.jpg', 'abc.jpg', key.replace('.jpg', '.png'), 3]) assert.throws(() => storageKey(value), { code: 'INVALID_INPUT' });
  assert.equal(uploadId('upload-1234567890ab'), 'upload-1234567890ab');
  assert.throws(() => uploadId('short'), { code: 'INVALID_INPUT' });
});
