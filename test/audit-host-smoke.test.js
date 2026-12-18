import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('host live smoke requires opt-in and both configured roles before any Runtime side effect', t => {
  const root = mkdtempSync(join(tmpdir(), 'host-smoke-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = resolve(import.meta.dirname, '../scripts/audit-host-smoke.mjs');
  const withoutOptIn = spawnSync(process.execPath, [entry], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(withoutOptIn.status, 0);
  assert.match(withoutOptIn.stderr, /Explicit opt-in required/);
  const config = join(root, 'models.json'), evidence = join(root, 'evidence');
  writeFileSync(config, JSON.stringify({ implementer: 'provider/team/model' }));
  const missingRole = spawnSync(process.execPath, [entry, '--run-live', join(root, 'missing-binary'), config, evidence],
    { encoding: 'utf8', windowsHide: true });
  assert.notEqual(missingRole.status, 0);
  assert.match(missingRole.stderr, /Configured auditor required/);
  assert.equal(existsSync(evidence), false);
});
