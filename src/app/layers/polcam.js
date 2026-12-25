import { createPolcamLayer } from '../../layers/polcam/index.js';
import * as context from '../../data/contextStore.js';
import * as picking from '../../data/pickRegistry.js';
import * as render from '../../renderGovernor.js';
import { refreshTrackedReadout } from '../../data/trackedReadout.js';

/** Bind Poland's sensor layers to the established selection and render owners. */
export function createApplicationPolcam() {
  return ['meteo', 'air', 'camera', 'flow', 'wim'].map((kind) =>
    createPolcamLayer({
      kind,
      services: {
        context,
        picking,
        render,
        refreshReadout: refreshTrackedReadout,
      },
    }),
  );
}
