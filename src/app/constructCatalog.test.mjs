import { createSurfaceServices } from './surfaceServices.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicationCatalog } from './constructCatalog.js';
import { createStandaloneLayerSources } from '../standalone/layerSources.js';
import { catalogControlServices } from './catalog.js';
import { LayerLifecycle } from '../data/lifecycle.js';
import { LayerPanel } from '../ui/layerPanel.js';

function fixtureSources(ids, calls) {
  const sources = createStandaloneLayerSources();
  sources.military = {
    getSnapshot: async () => {
      throw new Error('Use identity acquisition');
    },
    async getIdentities(_query, { signal }) {
      calls.push(signal);
      return ids;
    },
  };
  return sources;
}

test('catalogs construct distinct layers and classification from their supplied source', async (t) => {
  const a = new AbortController();
  const b = new AbortController();
  t.after(() => {
    a.abort();
    b.abort();
  });
  const callsA = [];
  const callsB = [];
  const first = createApplicationCatalog({
    sources: fixtureSources(['abc123'], callsA),
    signal: a.signal,
    surface: fixtureSurface(a.signal),
  });
  const second = createApplicationCatalog({
    sources: fixtureSources(['def456'], callsB),
    signal: b.signal,
    surface: fixtureSurface(b.signal),
  });
  assert.equal(first.layers.length, 28);
  assert.ok(first.get('transit'));
  assert.ok(first.get('hamburg-signals'));
  assert.ok(first.get('hamburg-rsu'));
  const sensorIds = ['pl-meteo', 'pl-air', 'pl-camera', 'pl-flow', 'pl-wim'];
  const sensorPresentation = [
    ['Stacje pogodowe', '#087fa7'],
    ['Jakość powietrza', '#ab5909'],
    ['Kamery drogowe', '#2060ba'],
    ['Natężenie ruchu', '#047d73'],
    ['Ważenie w ruchu', '#8753b5'],
  ];
  assert.deepEqual(
    first.layers.slice(0, 5).map(({ id }) => id),
    sensorIds,
  );
  for (const [index, id] of sensorIds.entries()) {
    assert.equal(first.get(id).name, sensorPresentation[index][0]);
    assert.equal(first.get(id).color, sensorPresentation[index][1]);
  }
  const order = first.layers.map(({ id }) => id);
  assert.deepEqual(
    order.slice(order.indexOf('traffic'), order.indexOf('directions') + 1),
    ['traffic', 'cctv', 'radio', 'transit', 'bikeshare', 'directions'],
  );
  assert.ok(first.get('bhote-koshi-2026'));
  assert.ok(first.get('bhote-koshi-locator'));
  const lifecycle = new LayerLifecycle({});
  for (const layer of first.layers) lifecycle.register(layer);
  const rows = lifecycle.getAll();
  for (const id of sensorIds) {
    const row = rows.find((row) => row.id === id);
    assert.equal(row.showInTogglePanel, true);
    assert.equal(row.enabled, false);
    assert.match(row.color, /^#[0-9a-f]{6}$/i);
    assert.equal(typeof first.get(id).getRowControls, 'function');
    if (['pl-camera', 'pl-flow', 'pl-wim'].includes(id))
      assert.match(LayerPanel.prototype._buildMetaText(row), /Brak źródła/);
  }
  const originalDocument = globalThis.document;
  const createElement = () => ({
    children: [],
    style: {},
    dataset: {},
    attributes: {},
    className: '',
    classList: { toggle() {} },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    set innerHTML(value) {
      if (value === '') this.children = [];
    },
    querySelector(selector) {
      const visit = (node) => {
        if (node.className === selector.slice(1)) return node;
        for (const child of node.children) {
          const result = visit(child);
          if (result) return result;
        }
        return null;
      };
      return visit(this);
    },
  });
  globalThis.document = { createElement };
  const panel = new LayerPanel({
    getLayers: () => rows.filter((row) => sensorIds.includes(row.id)),
    isEnabled: () => false,
    setEnabled: async () => true,
    setLayerParams: () => true,
    hasRowControls: () => false,
    getRowControls: () => null,
    subscribeRowControls: () => null,
  });
  try {
    const container = createElement();
    panel.mount(container);
    assert.equal(container.children[0].textContent, 'Polska · Sensory');
    for (const [index, row] of container.children.slice(1).entries()) {
      assert.equal(row.dataset.layerId, sensorIds[index]);
      assert.equal(
        row.querySelector('.data-icon').style.color,
        sensorPresentation[index][1],
      );
      assert.equal(row.querySelector('.data-toggle-btn').textContent, 'OFF');
      const meta = row.querySelector('.data-toggle-meta').textContent;
      assert.doesNotMatch(meta, /never/);
      if (['pl-camera', 'pl-flow', 'pl-wim'].includes(sensorIds[index]))
        assert.equal(meta, 'Brak źródła');
    }
  } finally {
    panel.destroy();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
  for (const id of ['bhote-koshi-2026', 'bhote-koshi-locator']) {
    assert.equal(
      rows.find((row) => row.id === id)?.showInTogglePanel,
      false,
      `${id} remains registered for Scenes but is absent from Data Layers`,
    );
    assert.equal(typeof first.get(id).enable, 'function');
    assert.equal(typeof first.get(id).setParams, 'function');
  }
  assert.equal(
    rows.find((row) => row.id === 'flights')?.showInTogglePanel,
    true,
    'ordinary data layer entries remain visible',
  );
  assert.deepEqual(
    first.layers.map(({ id }) => id),
    second.layers.map(({ id }) => id),
  );
  for (const layer of first.layers)
    assert.notEqual(layer, second.get(layer.id));
  assert.equal(
    catalogControlServices(first).satellitesLayer,
    first.get('satellites'),
  );
  assert.equal(callsA.length, 0, 'construction must not acquire');
  await first.militaryRegistry.refreshMilitaryRegistryIfStale();
  await second.militaryRegistry.refreshMilitaryRegistryIfStale();
  assert.equal(first.militaryRegistry.isMilitaryIcao('abc123'), true);
  assert.equal(first.militaryRegistry.isMilitaryIcao('def456'), false);
  assert.equal(second.militaryRegistry.isMilitaryIcao('def456'), true);
  a.abort();
  assert.equal(callsA[0].aborted, true);
  assert.equal(first.militaryRegistry.isMilitaryIcao('abc123'), false);
  assert.equal(callsB[0].aborted, false);
  assert.equal(second.militaryRegistry.isMilitaryIcao('def456'), true);
});

test('invalid or already cancelled construction fails before classification can acquire', () => {
  const lifetime = new AbortController();
  assert.throws(
    () =>
      createApplicationCatalog({
        sources: {},
        signal: lifetime.signal,
        surface: fixtureSurface(lifetime.signal),
      }),
    /catalog source/,
  );
  lifetime.abort();
  assert.throws(
    () =>
      createApplicationCatalog({
        sources: createStandaloneLayerSources(),
        signal: lifetime.signal,
      }),
    { name: 'AbortError' },
  );
});

function fixtureSurface(signal) {
  return createSurfaceServices({
    terrainSource: { getHeights: async () => [] },
    signal,
    eventTarget: null,
  });
}
