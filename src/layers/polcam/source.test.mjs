import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPolcamSource,
  parseSnapshot,
  measurementStatus,
} from './source.js';

const generatedAt = '2026-04-04T10:00:00Z';
const now = Date.parse(generatedAt);
const point = {
  id: 'imgw:0',
  layer: 'meteo',
  source: 'IMGW-PIB',
  name: 'Stacja',
  lat: 52.13,
  lon: 19.724532,
  value: 0,
  observedAt: generatedAt,
};
const snapshot = (...sensors) => ({ version: 1, generatedAt, sensors });
test('preserves zero, source coordinates and the original timestamp', () => {
  const { rows } = parseSnapshot(snapshot(point), 'meteo', now);
  assert.deepEqual(rows, [point]);
  assert.equal(measurementStatus(rows[0], now + 7200000), 'fresh');
  assert.equal(measurementStatus(rows[0], now + 7200001), 'stale');
  assert.equal(
    measurementStatus({ ...point, observedAt: null, value: null }, now),
    'unknown',
  );
  assert.equal(measurementStatus(point, now - 1), 'unknown');
  assert.equal(parseSnapshot(snapshot(point), 'air', now).rows.length, 0);
});
test('rejects invalid snapshots, false positions, replayed IDs and invalid measurement pairs', () => {
  for (const patch of [
    { id: '' },
    { lon: '20' },
    { lat: 21, lon: 52 },
    { lat: NaN },
    { value: null },
    { observedAt: null },
    { value: Infinity },
    { source: 'test' },
    { observedAt: '2026-04-04T11:00:00Z' },
    { observedAt: '2026-02-31T12:00:00Z' },
  ])
    assert.throws(() =>
      parseSnapshot(snapshot({ ...point, ...patch }), 'meteo', now),
    );
  assert.throws(() => parseSnapshot(snapshot(point, point), 'meteo', now));
  assert.throws(() => parseSnapshot({ version: 2, sensors: [] }, 'meteo', now));
  assert.throws(() => parseSnapshot(snapshot(point), 'meteo', now - 600000));
  assert.doesNotThrow(() =>
    parseSnapshot(
      snapshot({ ...point, value: null, observedAt: null }),
      'meteo',
      now,
    ),
  );
});
test('never substitutes the SPA, cached data or mock points for a missing feed', async () => {
  let count = 0;
  const source = createPolcamSource({
    now: () => now,
    fetchImpl: async (url, opts) => {
      count++;
      assert.equal(url, '/polcam-sensors.json');
      assert.equal(opts.cache, 'no-store');
      assert.equal(opts.credentials, 'same-origin');
      return new Response(JSON.stringify(snapshot(point)), {
        headers: {
          'Content-Type':
            count === 1 ? 'text/html' : 'application/json; charset=utf-8',
        },
      });
    },
  });
  await assert.rejects(source.getSnapshot({ kind: 'meteo' }));
  const result = await source.getSnapshot({ kind: 'meteo' });
  assert.equal(result.rows.length, 1);
  const c = new AbortController();
  c.abort();
  await assert.rejects(source.getSnapshot({ kind: 'meteo', signal: c.signal }));
  assert.equal(count, 2);
});
test('a later explicit gap cannot appear as current activity; a later valid zero can', () => {
  const gap = {
    ...point,
    observedAt: '2026-04-04T09:00:00Z',
    missingAt: generatedAt,
  };
  const { rows } = parseSnapshot(snapshot(gap), 'meteo', now);
  assert.equal(measurementStatus(rows[0], now), 'unknown');
  assert.equal(rows[0].value, 0);
  assert.throws(() =>
    parseSnapshot(
      snapshot({ ...gap, missingAt: '2026-04-04T08:00:00Z' }),
      'meteo',
      now,
    ),
  );
  assert.equal(measurementStatus({ ...point, missingAt: null }, now), 'fresh');
});
