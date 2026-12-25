// Both public feeds publish hourly observations. Use the same two-hour
// freshness window as the collector. No timestamp here denotes device uptime.
export const FRESH_MS = 2 * 60 * 60 * 1000;
const PROVIDERS = { meteo: 'IMGW-PIB', air: 'GIOŚ' };

function utc(text) {
  if (
    typeof text !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(text)
  )
    return NaN;
  const ms = Date.parse(text);
  return Number.isFinite(ms) &&
    new Date(ms).toISOString().slice(0, 19) === text.slice(0, 19)
    ? ms
    : NaN;
}

export function measurementStatus(row, now) {
  const age = now - utc(row.observedAt);
  if (
    row.missingAt ||
    !Number.isFinite(row.value) ||
    !Number.isFinite(age) ||
    age < 0
  )
    return 'unknown';
  return age <= FRESH_MS ? 'fresh' : 'stale';
}

function label(value) {
  return (
    typeof value === 'string' &&
    value.trim() &&
    value.length <= 180 &&
    !/[<>\p{Cc}]/u.test(value)
  );
}

export function parseSnapshot(data, kind, now) {
  const generated = utc(data?.generatedAt);
  if (
    data?.version !== 1 ||
    !Array.isArray(data.sensors) ||
    data.sensors.length > 10000 ||
    !Number.isFinite(generated) ||
    generated > now + 60000 ||
    !Object.hasOwn(PROVIDERS, kind)
  )
    throw new Error('Nieprawidłowy plik pomiarów');
  const ids = new Set();
  const rows = [];
  for (const s of data.sensors) {
    if (s?.layer !== kind) continue;
    const { id, layer, name, source, lat, lon, value, observedAt, missingAt } =
      s;
    const validReading = Number.isFinite(value) && utc(observedAt) <= generated;
    if (
      (missingAt != null &&
        !(
          utc(missingAt) <= generated &&
          (observedAt === null || utc(missingAt) > utc(observedAt))
        )) ||
      !label(id) ||
      ids.has(id) ||
      !label(name) ||
      source !== PROVIDERS[kind] ||
      !Number.isFinite(lat) ||
      lat < 48 ||
      lat > 56 ||
      !Number.isFinite(lon) ||
      lon < 13 ||
      lon > 25 ||
      !(validReading || (value === null && observedAt === null))
    )
      throw new Error('Nieprawidłowy rekord sensora');
    ids.add(id);
    rows.push({
      id,
      layer,
      name,
      source,
      lat,
      lon,
      value,
      observedAt,
      ...(missingAt ? { missingAt } : {}),
    });
  }
  return { rows, generated };
}

export function createPolcamSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = Date.now,
} = {}) {
  return {
    async getSnapshot({ kind, signal }) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(12000);
      const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await fetchImpl('/polcam-sensors.json', {
        signal: active,
        cache: 'no-store',
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'error',
        headers: { Accept: 'application/json' },
      });
      if (
        !response.ok ||
        !/^application\/json(?:;|$)/i.test(
          response.headers.get('content-type') || '',
        )
      )
        throw new Error('Brak pliku pomiarów');
      const data = await response.json();
      active.throwIfAborted();
      return parseSnapshot(data, kind, now());
    },
  };
}
