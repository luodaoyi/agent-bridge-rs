import { join } from 'node:path';

import { runHeadlessProbe } from './headless-worker-probe.mjs';

// Isolate CLI session state, logs and cache. An existing authentication method
// must work without reading, copying or changing the original CLI config.
await runHeadlessProbe('copilot', 'copilot_headless_jsonl', 'COPILOT_BIN', dir => ({
  COPILOT_HOME: join(dir, 'copilot-home'),
  COPILOT_CACHE_HOME: join(dir, 'copilot-cache'),
  COPILOT_ALLOW_ALL: 'false',
  COPILOT_ASSISTED_APPROVAL: 'false',
}));
