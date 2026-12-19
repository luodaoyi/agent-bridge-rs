import { join } from 'node:path';

import { runHeadlessProbe } from './headless-worker-probe.mjs';

// The native data root includes OAuth and logs. Do not copy the real profile;
// run only when an approved authentication method works with an isolated home.
await runHeadlessProbe('kimi', 'kimi_acp', 'KIMI_BIN', dir => ({
  KIMI_CODE_HOME: join(dir, 'kimi-home'),
}));
