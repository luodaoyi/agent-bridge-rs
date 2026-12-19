import { join } from 'node:path';

import { runHeadlessProbe } from './headless-worker-probe.mjs';

// This redirects the normal CLI profile/cache locations, not OS credentials
// or arbitrary vendor/plugin writes. Do not transfer the user's real profile.
await runHeadlessProbe('qoder', 'qoder_headless_jsonl', 'QODER_BIN', dir => ({
  HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
  QODER_CONFIG_DIR: join(dir, 'qoder-config'),
  XDG_CONFIG_HOME: join(dir, 'config'),
  XDG_CACHE_HOME: join(dir, 'cache'),
  XDG_DATA_HOME: join(dir, 'data'),
}));
