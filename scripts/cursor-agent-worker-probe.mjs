import { runHeadlessProbe } from './headless-worker-probe.mjs';

await runHeadlessProbe('cursor-agent', 'cursor_agent_headless_json', 'CURSOR_AGENT_BIN');
