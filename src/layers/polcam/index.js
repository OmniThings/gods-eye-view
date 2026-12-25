import * as C from 'cesium';
import { announceNavigationAuthority } from '../../navigationPolicy.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { createPolcamSource, measurementStatus } from './source.js';

const TYPES = {
  meteo: {
    name: 'Stacje pogodowe',
    color: '#087fa7',
    source: 'IMGW-PIB',
    url: 'https://danepubliczne.imgw.pl/apiinfo',
    metric: 'Temperatura',
    unit: '°C',
  },
  air: {
    name: 'Jakość powietrza',
    color: '#ab5909',
    source: 'GIOŚ',
    url: 'https://powietrze.gios.gov.pl/pjp/content/api',
    metric: 'PM2,5',
    unit: 'µg/m³',
  },
  camera: { name: 'Kamery drogowe', color: '#2060ba' },
  flow: { name: 'Natężenie ruchu', color: '#047d73' },
  wim: { name: 'Ważenie w ruchu', color: '#8753b5' },
};
const STATUS = {
  fresh: { label: 'Aktualny', color: '#20db98', size: 12 },
  stale: { label: 'Opóźniony', color: '#ffb334', size: 10 },
  unknown: { label: 'Brak pomiaru', color: '#aab4bf', size: 8 },
};
const MAX_EXPORT_AGE = 5 * 60000;
const number = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 6 });
const date = new Intl.DateTimeFormat('pl-PL', {
  timeZone: 'Europe/Warsaw',
  dateStyle: 'short',
  timeStyle: 'short',
});

/** One native layer per feed. The marker centre denotes type, its rim the last observation. */
export function createPolcamLayer({
  kind,
  services,
  now = Date.now,
  source = createPolcamSource({ now }),
  eventTarget = typeof window === 'undefined' ? null : window,
  handlerFactory = (canvas) => new C.ScreenSpaceEventHandler(canvas),
} = {}) {
  if (!Object.hasOwn(TYPES, kind))
    throw new TypeError('Nieznana warstwa sensorów');
  const spec = TYPES[kind];
  const { name, color } = spec;
  const id = 'pl-' + kind;
  const context = services.context;
  const render = () => services.render.governorRequestRender('polcam-layer');
  let viewer, ds, handler, removeTracking, credit, request;
  let enabled = false,
    destroyed = false;
  let snapshot = null,
    error = null,
    selected = null;
  let counts = { fresh: 0, stale: 0, unknown: 0 };
  const exportStale = () =>
    Boolean(snapshot && (error || now() - snapshot.generated > MAX_EXPORT_AGE));

  function highlight(entity, active) {
    entity.point.pixelSize =
      STATUS[entity.sensorStatus].size + (active ? 5 : 0);
    entity.point.outlineWidth = active ? 3 : 2;
  }
  function deselect(clear = false) {
    if (!selected) return;
    highlight(selected, false);
    selected = null;
    if (clear) context.clearSelectedEntityContextForLayer(id);
    render();
  }
  function click({ position }) {
    if (!enabled || !isPointerFree()) return;
    const picked = viewer.scene.pick(position);
    const entity = picked?.id;
    if (!picked || entity === selected) return deselect(true);
    if (!(entity instanceof C.Entity) || !ds.entities.contains(entity)) return;
    deselect();
    selected = entity;
    highlight(entity, true);
    context.selectEntityContext(entity);
    render();
  }
  function onSelection(e) {
    if (selected && e.detail?.id !== selected.id) deselect();
  }
  function onClear(e) {
    if (!e.detail?.layerId || e.detail.layerId === id) deselect();
  }
  const onTracking = () => deselect(true);
  function card(row, status, late) {
    const details = [
      late
        ? 'Bez aktualizacji · ostatni zapis'
        : STATUS[status].label + ' · odczyt godzinowy',
      row.missingAt && 'Luka · ' + date.format(new Date(row.missingAt)),
      row.value === null
        ? 'Brak pomiaru w historii'
        : (row.missingAt ? 'Ostatni · ' : '') +
          spec.metric +
          ' · ' +
          number.format(row.value) +
          ' ' +
          spec.unit,
      row.observedAt &&
        date.format(new Date(row.observedAt)) + ' · czas polski',
      row.source + ' · ' + row.id,
      row.lat.toFixed(6) + '° N  ' + row.lon.toFixed(6) + '° E',
    ].filter(Boolean);
    return {
      title: row.name,
      details,
      accent: color,
      selected: true,
      cardStyle: 'tactical',
      anchorRadiusPx: 12,
      anchorRadiusScale: null,
    };
  }

  function display() {
    const rows = snapshot?.rows ?? [];
    const current = now();
    const late = exportStale();
    const retained = new Set(rows.map((r) => id + ':' + r.id));
    counts = { fresh: 0, stale: 0, unknown: 0 };
    ds.entities.suspendEvents();
    try {
      if (selected && !retained.has(selected.id)) deselect(true);
      for (const entity of [...ds.entities.values])
        if (!retained.has(entity.id)) ds.entities.remove(entity);
      context.removeEntityContextsForLayer(id, { retainIds: retained });
      for (const row of rows) {
        const key = id + ':' + row.id;
        const status = late ? 'unknown' : measurementStatus(row, current);
        counts[status]++;
        // Never jitter or offset a station. Keep the same Entity through polls so
        // Cesium, the pick owner and the inspector all reference the same point.
        const position = C.Cartesian3.fromDegrees(row.lon, row.lat);
        const entity =
          ds.entities.getById(key) ||
          ds.entities.add({
            id: key,
            point: {
              color: C.Color.fromCssColorString(color),
              heightReference: C.HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: 1_800_000,
              scaleByDistance: new C.NearFarScalar(5000, 1.35, 1700000, 0.72),
            },
          });
        entity.name = row.name;
        entity.position = position;
        entity.gevTrackedId = key;
        entity.gevDisplayPosition = () => position;
        entity.sensorStatus = status;
        entity.point.outlineColor = C.Color.fromCssColorString(
          STATUS[status].color,
        );
        highlight(entity, entity === selected);
        entity.gevLabelModel = card(row, status, late);
        context.registerEntityContext(entity, {
          id: key,
          layerId: id,
          layerName: name,
          label: row.name,
          source: row.source,
          dataSource: ds,
          latitude: row.lat,
          longitude: row.lon,
          properties: {
            ...row,
            measurementStatus: status,
            exportStale: late,
            unit: spec.unit,
          },
        });
        if (entity === selected) services.refreshReadout(entity);
      }
    } finally {
      ds.entities.resumeEvents();
    }
    render();
  }

  function cameraBusy() {
    const classes = eventTarget?.document?.body?.classList;
    return Boolean(
      viewer?.trackedEntity ||
      classes?.contains('scene-playback-mode') ||
      classes?.contains('cockpit-mode'),
    );
  }
  function focusPoland() {
    if (!enabled || cameraBusy()) return;
    announceNavigationAuthority('polcam-poland-focus', { eventTarget });
    viewer.camera.flyTo({
      destination: C.Rectangle.fromDegrees(13.1, 48.55, 25.25, 55.55),
      duration: 1.25,
    });
  }

  const layer = {
    id,
    name,
    color,
    icon: '◉',
    source: spec.source || 'Brak źródła',
    updateInterval: spec.source ? 60000 : 0,
    async init(host) {
      if (viewer || destroyed) throw new Error('Warstwa już zainicjalizowana');
      viewer = host;
      const created = new C.CustomDataSource(id);
      ds = created;
      ds.show = false;
      await viewer.dataSources.add(created);
      if (destroyed) {
        viewer.dataSources.remove(created, true);
        return;
      }
      if (!spec.source) return;
      if (viewer.creditDisplay) {
        credit = new C.Credit(
          '<a href="' +
            spec.url +
            '" target="_blank" rel="noopener noreferrer">' +
            spec.source +
            '</a> · ' +
            spec.metric +
            ' · dane przetworzone',
          false,
        );
      }
      handler = handlerFactory(viewer.scene.canvas);
      handler.setInputAction(click, C.ScreenSpaceEventType.LEFT_CLICK);
      eventTarget?.addEventListener('gev:entity-selected', onSelection);
      eventTarget?.addEventListener('gev:entity-selection-cleared', onClear);
      eventTarget?.addEventListener(
        'gev:awareness-subject-selected',
        onTracking,
      );
      removeTracking = viewer.trackedEntityChanged?.addEventListener(() => {
        if (viewer.trackedEntity) onTracking();
      });
    },
    enable() {
      if (destroyed) return false;
      if (enabled) return true;
      enabled = true;
      ds.show = true;
      if (credit) viewer.creditDisplay.addStaticCredit(credit);
      if (spec.source)
        services.picking.registerPickOwner(id, (key) =>
          String(key).startsWith(id + ':'),
        );
      render();
    },
    async update(_viewer, { signal } = {}) {
      if (!enabled || destroyed || signal?.aborted) return false;
      if (!spec.source) return true;
      request?.abort();
      const active = new AbortController();
      request = active;
      const abort = () => active.abort();
      signal?.addEventListener('abort', abort, { once: true });
      try {
        let next;
        try {
          next = await source.getSnapshot({ kind, signal: active.signal });
          if (snapshot && next.generated < snapshot.generated)
            throw new Error('Starszy eksport');
        } catch {
          if (active.signal.aborted || request !== active) return false;
          // Keep the layer enabled for automatic recovery, but withdraw all
          // fresh indicators until a valid response arrives.
          error = 'Brak aktualizacji pomiarów';
          display();
          return true;
        }
        if (active.signal.aborted || request !== active) return false;
        snapshot = next;
        error = null;
        display();
        return true;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (request === active) request = null;
      }
    },
    disable() {
      request?.abort();
      request = null;
      if (!enabled) return;
      enabled = false;
      deselect(true);
      ds.show = false;
      ds.entities.removeAll();
      context.removeEntityContextsForLayer(id);
      snapshot = null;
      error = null;
      counts = { fresh: 0, stale: 0, unknown: 0 };
      if (credit) viewer.creditDisplay.removeStaticCredit(credit);
      services.picking.unregisterPickOwner(id);
      render();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      layer.disable();
      handler?.destroy();
      removeTracking?.();
      eventTarget?.removeEventListener('gev:entity-selected', onSelection);
      eventTarget?.removeEventListener('gev:entity-selection-cleared', onClear);
      eventTarget?.removeEventListener(
        'gev:awareness-subject-selected',
        onTracking,
      );
      if (ds) viewer.dataSources.remove(ds, true);
      ds = null;
    },
    getStats() {
      const count = snapshot?.rows.length || 0;
      const stale = exportStale();
      return {
        count,
        countLabel: enabled ? String(count) : '',
        lastUpdate: snapshot?.generated ?? null,
        loading: Boolean(request),
        stale,
        error: error || (stale ? 'Bez aktualizacji pomiarów' : null),
        status: count ? 'ready' : 'empty',
        source: spec.source || 'Polska',
        statusMessage: !spec.source
          ? 'Brak źródła'
          : snapshot && !count
            ? 'Brak stanowisk'
            : spec.metric + ' · pomiary godzinowe',
      };
    },
    getRowControls() {
      return {
        chips: spec.source
          ? [
              {
                id: 'poland',
                label: 'Pokaż Polskę',
                title: 'Dopasuj widok do granic Polski',
                onClick: focusPoland,
                disabled: cameraBusy(),
              },
            ]
          : [],
        legend: snapshot?.rows.length
          ? Object.entries(STATUS).map(([key, { label, color }]) => ({
              label:
                key === 'unknown' && exportStale() ? 'Bez aktualizacji' : label,
              color,
              count: counts[key],
              blurb:
                'Obwódka punktu oznacza świeżość pomiaru. Próg aktualności wynosi 2 godziny.',
            }))
          : [],
      };
    },
  };
  return layer;
}
