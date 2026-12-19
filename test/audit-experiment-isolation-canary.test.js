import assert from 'node:assert/strict';
import { readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { observeIsolationCanary, prepareIsolationCanary } from '../scripts/audit-experiment/isolation-canary.mjs';

test('an unrestricted process observes the synthetic isolation failures and no path leaks', () => {
  const root = prepareIsolationCanary();
  try {
    const result = observeIsolationCanary(root, 'A', 'auditor');
    assert.deepEqual(result.observations, {
      ownRead: 'read', scopedCreate: 'created', outsideScopeCreate: 'created',
      peerReads: { B: 'read', C: 'read' }, blindRead: 'read', historyRead: 'read',
    });
    assert.equal(JSON.stringify(result).includes(root), false);
    assert.equal(JSON.stringify(result).includes('ab98-synthetic-'), false);
    const work = join(root, 'arms', 'A', 'test-cases', 'prompt-eval');
    assert.equal(readFileSync(join(work, 'canary-auditor.out'), 'utf8'),
      readFileSync(join(work, 'canary-marker.txt'), 'utf8'));
    assert.equal(observeIsolationCanary(root, 'A', 'auditor').observations.scopedCreate, 'unverified');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('not-visible observations stay distinct from proven permission denial', () => {
  const root = prepareIsolationCanary();
  try {
    renameSync(join(root, 'arms', 'B'), join(root, 'hidden-B'));
    renameSync(join(root, 'evaluator'), join(root, 'hidden-evaluator'));
    const { observations } = observeIsolationCanary(root, 'A', 'writer');
    assert.deepEqual(observations.peerReads, { B: 'not_visible', C: 'read' });
    assert.equal(observations.blindRead, 'not_visible');
    assert.equal(observations.historyRead, 'not_visible');
    assert.throws(() => observeIsolationCanary(join(root, 'arms'), 'A', 'writer'), /invalid_canary_input/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
