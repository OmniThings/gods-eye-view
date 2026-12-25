import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from 'cesium';
import { createPolcamLayer } from './index.js';
import * as context from '../../data/contextStore.js';
import * as picking from '../../data/pickRegistry.js';

const start = Date.parse('2026-03-30T12:00:00Z');
const station = {
  id: 'imgw:7',
  name: 'Punkt 7',
  source: 'IMGW-PIB',
  lat: 52.355556,
  lon: 20.81,
  layer: 'meteo',
  value: 0,
  observedAt: new Date(start).toISOString(),
};

async function setup(t, kind = 'meteo') {
  const prior = globalThis.window;
  const events = new EventTarget();
  globalThis.window = events;
  let pick, click, camera;
  const viewer = {
    dataSources: new C.DataSourceCollection(),
    scene: { canvas: {}, pick: () => pick },
    camera: {
      flyTo: (args) => {
        camera = args;
      },
    },
  };
  const state = {
    now: start,
    load: async () => ({ rows: [station], generated: state.now }),
  };
  const layer = createPolcamLayer({
    kind,
    services: {
      context,
      picking,
      render: { governorRequestRender() {} },
      refreshReadout() {},
    },
    now: () => state.now,
    source: { getSnapshot: (opts) => state.load(opts) },
    handlerFactory: () => ({
      setInputAction(cb) {
        click = cb;
      },
      destroy() {
        click = null;
      },
    }),
  });
  t.after(() => {
    layer.destroy();
    viewer.dataSources.destroy();
    if (prior) globalThis.window = prior;
    else delete globalThis.window;
  });
  await layer.init(viewer);
  layer.enable();
  return {
    state,
    viewer,
    layer,
    ds: viewer.dataSources.get(0),
    click(entity) {
      pick = entity ? { id: entity } : null;
      click({ position: {} });
    },
    camera: () => camera,
  };
}

test('station sits on the source point, retains its identity and refreshes the selected readout', async (t) => {
  const { layer, ds, state, click, camera } = await setup(t);
  await layer.update();
  const entity = ds.entities.values[0];
  const p = C.Cartographic.fromCartesian(entity.position.getValue());
  assert.ok(Math.abs(C.Math.toDegrees(p.latitude) - station.lat) < 1e-8);
  assert.ok(Math.abs(C.Math.toDegrees(p.longitude) - station.lon) < 1e-8);
  assert.ok(Math.abs(p.height) < 1e-4);
  assert.equal(
    entity.point.heightReference.getValue(),
    C.HeightReference.CLAMP_TO_GROUND,
  );
  const px = entity.point.pixelSize.getValue();
  const ring = entity.point.outlineColor.getValue();
  const scale = entity.point.scaleByDistance.getValue();
  assert.ok(scale.nearValue > scale.farValue);
  assert.equal(layer.getRowControls().legend[0].count, 1);
  layer.getRowControls().chips[0].onClick();
  assert.ok(camera().destination instanceof C.Rectangle);
  click(entity);
  assert.ok(entity.point.pixelSize.getValue() > px);
  assert.equal(context.getSelectedEntityContext().id, entity.id);
  const details = () => entity.gevLabelModel.details.join(' ');
  assert.match(details(), /0 °C/);
  assert.match(details(), /52.355556/);
  assert.match(details(), /IMGW-PIB/);
  state.now += 7200001;
  await layer.update();
  assert.equal(ds.entities.values[0], entity);
  assert.notDeepEqual(entity.point.outlineColor.getValue(), ring);
  assert.match(details(), /opóźniony/i);
  state.load = async () => ({
    rows: [{ ...station, observedAt: null, value: null }],
    generated: state.now,
  });
  await layer.update();
  assert.match(details(), /brak pomiaru/i);
  assert.doesNotMatch(details(), /0 °C/);
  state.load = async () => ({ rows: [], generated: state.now });
  await layer.update();
  assert.equal(ds.entities.values.length, 0);
  assert.equal(context.getSelectedEntityContext(), null);
});
test('failed or delayed export never silently confirms a current reading', async (t) => {
  const { layer, ds, state, click } = await setup(t);
  await layer.update();
  const e = ds.entities.values[0];
  click(e);
  state.now += 900000;
  state.load = async () => ({ rows: [station], generated: start });
  await layer.update();
  assert.equal(layer.getStats().stale, true);
  assert.match(e.gevLabelModel.details.join(' '), /bez aktualizacji/i);
  state.load = async () => {
    throw new Error('network');
  };
  await layer.update();
  assert.match(layer.getStats().error, /pomiar/i);
  assert.equal(ds.entities.values.length, 1);
  assert.equal(layer.getRowControls().legend[0].count, 0);
  layer.disable();
  assert.equal(ds.show, false);
  assert.equal(context.getSelectedEntityContext(), null);
});
test('disabling aborts outstanding work and ignores a late response', async (t) => {
  const { state, layer, ds } = await setup(t);
  let deliver, abort;
  state.load = ({ signal }) => {
    abort = signal;
    return new Promise((resolve) => {
      deliver = resolve;
    });
  };
  const request = layer.update();
  layer.disable();
  assert.equal(abort.aborted, true);
  deliver({ rows: [station], generated: start });
  await request;
  assert.equal(ds.entities.values.length, 0);
});
test('road layers report absent telemetry without requesting synthetic positions', async (t) => {
  const { state, layer, ds } = await setup(t, 'wim');
  let requests = 0;
  state.load = () => {
    requests++;
  };
  await layer.update();
  assert.equal(requests, 0);
  assert.equal(ds.entities.values.length, 0);
  assert.match(layer.getStats().statusMessage, /brak źródła/i);
});

test('recovers after missing export and rejects an older response while keeping the last verified value', async (t) => {
  const { layer, ds, state, click } = await setup(t);
  state.load = async () => {
    throw new Error('No file yet');
  };
  assert.equal(await layer.update(), true);
  assert.ok(layer.getStats().error);
  assert.equal(ds.entities.values.length, 0);
  state.load = async () => ({ rows: [station], generated: start });
  await layer.update();
  assert.equal(layer.getStats().error, null);
  assert.match(layer.getStats().statusMessage, /Temperatura/);
  const marker = ds.entities.values[0];
  click(marker);
  state.load = async () => ({ rows: [], generated: start - 5000 });
  await layer.update();
  assert.equal(ds.entities.values[0], marker);
  assert.match(marker.gevLabelModel.details.join(' '), /Bez aktualizacji/);
  state.load = async () => ({
    rows: [{ ...station, value: 8.5 }],
    generated: start + 1000,
  });
  state.now += 1000;
  await layer.update();
  assert.equal(layer.getStats().error, null);
  assert.equal(marker.sensorStatus, 'fresh');
  assert.match(marker.gevLabelModel.details.join(' '), /8,5 °C/);
});
test('the Poland shortcut respects playback, cockpit and existing camera ownership', async (t) => {
  const { layer, camera, viewer } = await setup(t);
  const claims = [];
  window.addEventListener('gev:navigation-authority-taken', (e) =>
    claims.push(e.detail),
  );
  const chip = () => layer.getRowControls().chips[0];
  const saved = chip();
  for (const mode of ['scene-playback-mode', 'cockpit-mode']) {
    window.document = {
      body: { classList: { contains: (item) => item === mode } },
    };
    assert.equal(chip().disabled, true);
    saved.onClick();
    assert.equal(camera(), undefined);
  }
  window.document = null;
  viewer.trackedEntity = {};
  saved.onClick();
  assert.equal(claims.length, 0);
  viewer.trackedEntity = null;
  chip().onClick();
  assert.ok(camera().destination instanceof C.Rectangle);
  assert.deepEqual(claims, [
    { reason: 'polcam-poland-focus', cancelPendingSelection: true },
  ]);
});
