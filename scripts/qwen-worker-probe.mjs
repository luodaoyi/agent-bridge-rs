import { join } from 'node:path';

import { runHeadlessProbe } from './headless-worker-probe.mjs';

// Use a dedicated CLI home and runtime store. Authentication must already work
// without copying the existing profile; stop if it doesn't work in isolation.
await runHeadlessProbe('qwen', 'qwen_headless_jsonl', 'QWEN_BIN', dir => ({
  QWEN_HOME: join(dir, 'qwen-home'),
  QWEN_RUNTIME_DIR: join(dir, 'qwen-runtime'),
}));
