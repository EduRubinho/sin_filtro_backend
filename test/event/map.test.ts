import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapQuery, mapSearch } from '../../src/event/domain/MapActivity.ts';
test('búsqueda por radio valida coordenadas, radio y entradas vacías', () => {
  assert.deepEqual(mapSearch({ lat: '-12.04', lng: '-77.03' }), { latitude: -12.04, longitude: -77.03, radiusMeters: 5000 });
  assert.equal(mapSearch({ lat: '1e-7', lng: '0' }).latitude, 0.0000001);
  assert.equal(mapSearch({ lat: '0', lng: '0', radiusMeters: '500' }).radiusMeters, 500);
  for (const query of [{}, { lat: '', lng: '1' }, { lat: ['1', '2'], lng: '1' }, { lat: '91', lng: '1' },
    { lat: '1', lng: '-181' }, { lat: '1', lng: '1', radiusMeters: '0' }, { lat: '1', lng: '1', radiusMeters: '10001' },
    { lat: '1', lng: 'NaN' }, { lat: '1', lng: '1', status: 'draft' }]) {
    assert.throws(() => mapSearch(query), { code: 'INVALID_INPUT' });
  }
});
test('Activas consultan el área visible sin radio; Finalizadas conservan el radio', () => {
  assert.deepEqual(mapQuery({ south: '-18.1', west: '-70.3', north: '-17.9', east: '-70.1' }),
    { phase: 'active', bounds: { south: -18.1, west: -70.3, north: -17.9, east: -70.1 } });
  assert.deepEqual(mapQuery({ phase: 'finished', lat: '0', lng: '0', radiusMeters: '2000' }),
    { phase: 'finished', latitude: 0, longitude: 0, radiusMeters: 2000 });
  for (const query of [{ lat: '0', lng: '0' }, { south: '1', west: '0', north: '0', east: '1' }, { south: '0', west: '1', north: '1', east: '0' },
    { south: '-91', west: '0', north: '0', east: '1' }, { phase: 'finished', south: '0', west: '0', north: '1', east: '1' },
    { phase: ['finished'], lat: '0', lng: '0' }, { phase: 'all', lat: '0', lng: '0' }]) {
    assert.throws(() => mapQuery(query), { code: 'INVALID_INPUT' }, JSON.stringify(query));
  }
});
