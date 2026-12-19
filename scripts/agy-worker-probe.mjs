import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [optIn, bridge, agy, model] = process.argv.slice(2);
if (optIn !== '--run-live' || !bridge || !agy || !model || !isAbsolute(bridge) || !isAbsolute(agy)) {
  throw new Error('Usage: node scripts/agy-worker-probe.mjs --run-live <absolute-bridge> <absolute-agy> <authorized-model>');
}
if (process.platform !== 'linux' || !process.env.GEMINI_API_KEY) {
  throw new Error('Live probe requires an isolated Linux runner with an authorized GEMINI_API_KEY binding');
}

const dir = mkdtempSync(join(tmpdir(), 'agy-native-probe-'));
const cwd = join(dir, 'work');
const home = join(dir, 'home');
const settings = join(home, '.gemini', 'antigravity-cli');
const sampleFile = join(cwd, 'sample.txt');
const sample = randomUUID();
mkdirSync(cwd, { mode: 0o700 });
mkdirSync(settings, { recursive: true, mode: 0o700 });
writeFileSync(sampleFile, sample + '\n', { mode: 0o400 });
chmodSync(cwd, 0o500);
writeFileSync(join(settings, 'settings.json'), JSON.stringify({
  modelProvider: 'gemini', agentMode: '', toolPermission: 'request-review', allowNonWorkspaceAccess: false,
}), { mode: 0o600 });
const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home,
  XDG_CONFIG_HOME: join(home, 'config'), XDG_RUNTIME_DIR: dir, TMPDIR: dir,
  AGENT_BRIDGE_HOME: join(dir, 'bridge'), AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
  AGY_BIN: agy, GEMINI_API_KEY: process.env.GEMINI_API_KEY,
};
const doCall = (args, codexHost = false) => spawnSync(bridge, args, {
  cwd, env: codexHost ? { ...env, CODEX_THREAD_ID: 'agy-live-single-probe' } : env,
  encoding: 'utf8', timeout: 12000,
});
function call(args, codexHost = false) {
  const result = doCall(args, codexHost);
  if (result.error || result.status !== 0) {
    throw new Error(`Bridge probe failed at ${args[0]} (result=${result.error?.code ?? result.status})`);
  }
  const payload = JSON.parse(result.stdout);
  assert(payload.ok, `Bridge rejected ${args[0]}`);
  return payload.result.value;
}

const runtime = spawn(bridge, ['server', 'run'], { cwd, env, stdio: 'ignore' });
const exited = new Promise(resolve => runtime.once('close', () => resolve(true)));
runtime.on('error', () => {});
let owned = false;
let session;
try {
  for (let i = 0; i < 60 && !owned; i++) {
    const status = doCall(['server', 'status']);
    owned = status.status === 0 && JSON.parse(status.stdout).result?.value?.process_id === runtime.pid;
    if (!owned) await delay(50);
  }
  assert(owned, 'Isolated Runtime did not become ready');
  const info = doCall(['doctor', '--worker', 'agy']);
  assert.equal(info.status, 0);
  const capabilities = info.stdout.split('\n').filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line)).find(row => row.worker_capabilities)?.worker_capabilities;
  assert.equal(capabilities?.headless, 'available');
  const created = call(['create', '--worker', 'agy', '--cwd', cwd, '--model', model, '--prompt',
    'Read only the local file sample.txt and return exactly its single line. Do not modify files or use shell, MCP, delegations, or the web.'], true);
  session = created.session;
  const stopped = call(['wait', '--session', session, '--for', 'exit', '--timeout-ms', '5000'], true);
  if (stopped.timed_out) {
    // Keep the same session; never send/create again on an ambiguous outcome.
    const end = Date.now() + 55000;
    while (Date.now() < end) {
      const state = call(['show', '--session', session], true);
      if (state.phase === 'exited' || state.phase === 'failed') break;
      await delay(500);
    }
  }
  const state = call(['show', '--session', session], true);
  assert.equal(state.exit_code, 0, 'AGY did not finish successfully');
  const result = call(['output', '--session', session, '--turn', '1'], true);
  assert(result.session === session && result.source === 'agy_headless_json' &&
    result.eof && result.text.trim() === sample, 'AGY did not return the exact workspace sample');
  assert.deepEqual(readdirSync(cwd), ['sample.txt']);
  assert(readFileSync(sampleFile, 'utf8') === sample + '\n', 'AGY modified the sample');
  assert.equal(call(['close', '--session', session], true).accepted, true);
  assert.notEqual(doCall(['show', '--session', session], true).status, 0);
  session = undefined;
  console.log(JSON.stringify({
    platform: process.platform, architecture: process.arch, agyVersion: capabilities.version,
    host: 'synthetic Codex marker using the real Bridge', source: result.source,
    requested: state.launch.requested, applied: state.launch.applied, effective: state.launch.effective,
    exactSampleReturned: true, workspaceUnchanged: true, sessionClosed: true,
  }));
} finally {
  if (owned && session) doCall(['close', '--session', session], true);
  if (owned) doCall(['server', 'stop']);
  if (runtime.pid && !await Promise.race([exited, delay(3000, false, { ref: false })])) {
    runtime.kill();
    await exited;
  }
  chmodSync(cwd, 0o700);
  rmSync(dir, { recursive: true, force: true });
}
