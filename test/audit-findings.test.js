import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  beginRepairBatch,
  completeRepairBatchValidation,
  evaluateFindingsPassGate,
  getFindingsState,
  lookupFindingHistory,
  markRepairBatchInterrupted,
  mergeRoots,
  recordFinding,
  reopenRoot,
} from '../scripts/audit-controller/findings.mjs';

import { applyRecordFinding } from '../scripts/audit-controller/findings-state.mjs';

const TASK_ID = 'task-findings-95';

function withSandbox(fn) {
  const root = mkdtempSync(join(tmpdir(), 'ab-audit-findings-'));
  try {
    return fn(join(root, 'state'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function completeEvidence(overrides = {}) {
  return {
    title: 'Rejects legitimate input',
    caseId: 'case-login-1',
    requirementIds: ['AC-1'],
    expected: 'Valid input is accepted',
    trigger: 'Submit a valid login payload',
    actual: 'Request is rejected with an error',
    impact: 'Legitimate users cannot log in',
    evidence: ['input.json + observed response'],
    status: 'confirmed',
    reason: 'Observed by executable reproduction',
    ...overrides,
  };
}

test('complete evidence is required, significant unverified risk blocks PASS, and statuses require reasons', () => {
  withSandbox((stateDir) => {
    const incomplete = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: completeEvidence({ impact: '', status: 'confirmed' }),
    });
    assert.equal(incomplete.ok, false);
    assert.equal(incomplete.errorCode, 'INCOMPLETE_EVIDENCE');
    assert.deepEqual(incomplete.missing, ['impact']);

    const missingReason = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: { ...completeEvidence(), reason: '' },
    });
    assert.equal(missingReason.ok, false);
    assert.equal(missingReason.errorCode, 'REASON_REQUIRED');

    const invalidStatus = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: { ...completeEvidence(), status: 'maybe' },
    });
    assert.equal(invalidStatus.ok, false);
    assert.equal(invalidStatus.errorCode, 'INVALID_STATUS');

    const afterRejected = getFindingsState({ stateDir, taskId: TASK_ID });
    assert.equal(afterRejected.ok, true);
    assert.equal(Object.keys(afterRejected.state.roots).length, 0);

    const significant = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Possible data loss during rename',
        caseId: 'case-rename-risk',
        requirementIds: ['AC-2'],
        status: 'pending',
        significant: true,
        severity: 'critical',
        reason: 'Credible severe risk needs targeted verification',
      },
    });
    assert.equal(significant.ok, true);
    const blocked = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(blocked.pass, false);
    assert.ok(blocked.blockers.some((b) => b.type === 'unverified_significant_risk'));

    const resolvedRisk = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Possible data loss during rename',
        caseId: 'case-rename-risk',
        requirementIds: ['AC-2'],
        rootId: significant.rootId,
        status: 'resolved',
        reason: 'Executable replay shows old files are preserved',
      },
    });
    assert.equal(resolvedRisk.ok, true);
    assert.equal(
      evaluateFindingsPassGate(getFindingsState({ stateDir, taskId: TASK_ID }).state).pass,
      true
    );

    const confirmed = recordFinding({ stateDir, taskId: TASK_ID, finding: completeEvidence() });
    assert.equal(confirmed.ok, true);
    const blockedByDefect = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(blockedByDefect.pass, false);
    assert.ok(blockedByDefect.blockers.some((b) => b.type === 'confirmed_defect'));

    const rejected = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Style suggestion',
        caseId: 'case-style',
        requirementIds: ['AC-9'],
        status: 'rejected',
        reason: 'No observable behavior change',
      },
    });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.root.status, 'rejected');
    assert.equal(rejected.root.statusReason, 'No observable behavior change');

    const outOfScope = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Unrelated package issue',
        caseId: 'case-unrelated',
        requirementIds: ['AC-9'],
        status: 'out_of_scope',
        reason: 'Outside frozen requirement and write scope',
      },
    });
    assert.equal(outOfScope.ok, true);
    assert.equal(outOfScope.root.status, 'out_of_scope');
  });
});

test('renamed cases require history check, unrelated issues stay independent, merge deduplicates batch IDs, and reopen/session preserves history', () => {
  withSandbox((stateDir) => {
    const root1 = recordFinding({ stateDir, taskId: TASK_ID, finding: completeEvidence() });
    assert.equal(root1.ok, true);
    assert.equal(root1.rootId, 'root-1');

    const renamed = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Login rejects valid credentials',
        status: 'confirmed',
      },
    });
    assert.equal(renamed.ok, false);
    assert.equal(renamed.errorCode, 'HISTORY_CHECK_REQUIRED');
    assert.equal(renamed.titleChanged, true);
    assert.equal(renamed.history[0].rootId, 'root-1');

    const history = lookupFindingHistory({
      stateDir,
      taskId: TASK_ID,
      caseId: 'case-login-1',
      title: 'Rejects legitimate input',
      requirementIds: ['AC-1'],
    });
    assert.equal(history.ok, true);
    assert.ok(history.matches.some((m) => m.rootId === 'root-1' && m.matchedBy.includes('case')));
    assert.ok(history.matches.some((m) => m.rootId === 'root-1' && m.matchedBy.includes('title')));

    const attached = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Login rejects valid credentials',
        historyChecked: true,
        rootId: 'root-1',
        status: 'confirmed',
        reason: 'Confirmed same executable case after history check',
      },
    });
    assert.equal(attached.ok, true);
    assert.equal(attached.rootId, 'root-1');
    assert.equal(attached.root.titles.length, 2);

    const independent = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Logout loses session token',
        caseId: 'case-logout-2',
        requirementIds: ['AC-1'],
        status: 'confirmed',
        reason: 'Different executable case and root cause; shares requirement only',
      },
    });
    assert.equal(independent.ok, true);
    assert.equal(independent.rootId, 'root-2');

    const duplicate = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Another phrasing of login failure',
        caseId: 'case-login-duplicate',
        duplicateOf: 'root-1',
        status: 'duplicate',
        reason: 'Same root cause as root-1',
      },
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.rootId, 'root-1');
    assert.equal(duplicate.root.status, 'confirmed');
    assert.equal(duplicate.root.findings.length, 3);

    const b1 = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-1',
      rootIds: ['root-1'],
    });
    assert.equal(b1.ok, true);
    assert.equal(
      completeRepairBatchValidation({ stateDir, taskId: TASK_ID, batchId: 'batch-1' }).ok,
      true
    );
    const b2 = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-2',
      rootIds: ['root-2'],
    });
    assert.equal(b2.ok, true);
    assert.equal(
      completeRepairBatchValidation({ stateDir, taskId: TASK_ID, batchId: 'batch-2' }).ok,
      true
    );
    const shared = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-shared',
      rootIds: ['root-1', 'root-2', 'root-1'],
    });
    assert.equal(shared.ok, true);
    assert.deepEqual(shared.batch.rootIds, ['root-1', 'root-2']);
    assert.equal(
      completeRepairBatchValidation({ stateDir, taskId: TASK_ID, batchId: 'batch-shared' }).ok,
      true
    );

    const merged = mergeRoots({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: 'root-2',
      targetRootId: 'root-1',
      reason: 'Independent case traced to the same login root cause',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.sourceRootId, 'root-2');
    assert.equal(merged.targetRootId, 'root-1');
    assert.deepEqual(merged.dedupedBatchIds.sort(), ['batch-1', 'batch-2', 'batch-shared']);
    assert.equal(new Set(merged.target.repairBatches).size, merged.target.repairBatches.length);
    assert.equal(merged.source.status, 'duplicate');
    assert.equal(merged.source.mergedInto, 'root-1');
    const stateAfterMerge = getFindingsState({ stateDir, taskId: TASK_ID }).state;
    assert.deepEqual(stateAfterMerge.batches['batch-shared'].rootIds, ['root-1']);

    const resolved = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Login rejects valid credentials',
        historyChecked: true,
        rootId: 'root-1',
        status: 'resolved',
        reason: 'Validated fix in snapshot',
      },
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.root.status, 'resolved');

    const reopened = reopenRoot({
      stateDir,
      taskId: TASK_ID,
      rootId: 'root-1',
      reason: 'Regression observed in later snapshot',
    });
    assert.equal(reopened.ok, true);
    assert.equal(reopened.rootId, 'root-1');
    assert.equal(reopened.root.status, 'confirmed');
    assert.equal(reopened.root.reopenHistory.at(-1).previousStatus, 'resolved');
    assert.deepEqual(reopened.root.repairBatches, ['batch-1', 'batch-shared', 'batch-2']);

    const persisted = getFindingsState({ stateDir, taskId: TASK_ID }).state;
    assert.equal(persisted.roots['root-1'].rootId, 'root-1');
    assert.equal(persisted.roots['root-1'].findings.length, 5);
    assert.equal(persisted.roots['root-2'].mergedInto, 'root-1');
  });
});

test('interrupted repair keeps batch pending validation and blocks the next repair until validation completes', () => {
  withSandbox((stateDir) => {
    const a = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: completeEvidence({
        title: 'Case A fails',
        caseId: 'case-a',
        requirementIds: ['AC-1'],
      }),
    });
    const b = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Case B fails',
        caseId: 'case-b',
        requirementIds: ['AC-2'],
      },
    });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);

    const first = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-interrupted',
      rootIds: ['root-1', 'root-2', 'root-1'],
    });
    assert.equal(first.ok, true);
    assert.deepEqual(first.batch.rootIds, ['root-1', 'root-2']);
    assert.equal(first.batch.status, 'pending_validation');

    const interrupted = markRepairBatchInterrupted({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-interrupted',
      reason: 'validation process exited before finishing',
    });
    assert.equal(interrupted.ok, true);
    assert.equal(interrupted.batch.interrupted, true);

    const blocked = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-too-early',
      rootIds: ['root-1'],
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'PENDING_VALIDATION');
    assert.deepEqual(blocked.blockingBatches, ['batch-interrupted']);

    const gate = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(gate.pass, false);
    assert.ok(gate.blockers.some((x) => x.type === 'pending_validation'));

    const validated = completeRepairBatchValidation({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-interrupted',
      validation: { snapshot: 'snap-after' },
    });
    assert.equal(validated.ok, true);
    assert.equal(validated.batch.status, 'validated');

    const next = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-next',
      rootIds: ['root-1'],
    });
    assert.equal(next.ok, true);

    const pendingRoot = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Unconfirmed issue',
        caseId: 'case-pending',
        requirementIds: ['AC-3'],
        status: 'pending',
        reason: 'Waiting for verification',
      },
    });
    const notConfirmed = beginRepairBatch({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-bad',
      rootIds: [pendingRoot.rootId],
    });
    assert.equal(notConfirmed.ok, false);
    assert.equal(notConfirmed.errorCode, 'ROOT_NOT_CONFIRMED');
  });
});

test('merging confirmed or significant sources preserves blockers and pre-merge history across pending and terminal targets', () => {
  withSandbox((stateDir) => {
    const target = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: completeEvidence({
        title: 'Pending target',
        caseId: 'case-merge-pending-target',
        requirementIds: ['AC-1'],
        status: 'pending',
        reason: 'Waiting for verification',
      }),
    });
    const source = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Confirmed source',
        caseId: 'case-merge-confirmed-source',
        requirementIds: ['AC-2'],
        status: 'confirmed',
      },
    });
    const merged = mergeRoots({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: source.rootId,
      targetRootId: target.rootId,
      reason: 'Same root cause confirmed by source',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.target.status, 'confirmed');
    assert.equal(merged.target.statusHistory.at(-1).previousStatus, 'pending');
    assert.equal(merged.target.reopenHistory.length, 0);
    assert.equal(merged.source.statusHistory.at(-1).previousStatus, 'confirmed');
    assert.equal(merged.source.statusHistory.at(-1).status, 'duplicate');
    const gate = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(gate.pass, false);
    assert.ok(
      gate.blockers.some(
        (b) => b.type === 'confirmed_defect' && b.rootId === target.rootId
      )
    );
  });

  withSandbox((stateDir) => {
    const target = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: completeEvidence({
        title: 'Resolved target',
        caseId: 'case-merge-terminal-target',
        requirementIds: ['AC-1'],
        status: 'resolved',
        reason: 'Previously fixed',
      }),
    });
    const source = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Confirmed source',
        caseId: 'case-merge-confirmed-source-terminal',
        requirementIds: ['AC-2'],
        status: 'confirmed',
      },
    });
    const merged = mergeRoots({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: source.rootId,
      targetRootId: target.rootId,
      reason: 'Same root cause confirmed by source',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.target.status, 'confirmed');
    assert.equal(merged.target.reopenHistory.at(-1).previousStatus, 'resolved');
    assert.equal(merged.target.reopenHistory.at(-1).newStatus, 'confirmed');
    assert.equal(merged.source.statusHistory.at(-1).previousStatus, 'confirmed');
    const gate = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(gate.pass, false);
    assert.ok(
      gate.blockers.some(
        (b) => b.type === 'confirmed_defect' && b.rootId === target.rootId
      )
    );
  });

  withSandbox((stateDir) => {
    const target = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: completeEvidence({
        title: 'Pending target',
        caseId: 'case-merge-pending-target-risk',
        requirementIds: ['AC-1'],
        status: 'pending',
        reason: 'Waiting for verification',
      }),
    });
    const source = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Significant pending source',
        caseId: 'case-merge-significant-source',
        requirementIds: ['AC-2'],
        status: 'pending',
        significant: true,
        severity: 'critical',
        reason: 'Credible severe risk needs targeted verification',
      },
    });
    const merged = mergeRoots({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: source.rootId,
      targetRootId: target.rootId,
      reason: 'Same risk root cause',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.target.status, 'pending');
    assert.equal(merged.target.significant, true);
    assert.equal(merged.target.severity, 'critical');
    assert.equal(merged.source.statusHistory.at(-1).previousStatus, 'pending');
    const gate = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(gate.pass, false);
    assert.ok(
      gate.blockers.some(
        (b) => b.type === 'unverified_significant_risk' && b.rootId === target.rootId
      )
    );
  });

  withSandbox((stateDir) => {
    const target = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: completeEvidence({
        title: 'Resolved target',
        caseId: 'case-merge-terminal-target-risk',
        requirementIds: ['AC-1'],
        status: 'resolved',
        reason: 'Previously fixed',
      }),
    });
    const source = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Critical pending source',
        caseId: 'case-merge-critical-source',
        requirementIds: ['AC-2'],
        status: 'pending',
        severity: 'critical',
        reason: 'Credible severe risk needs targeted verification',
      },
    });
    const merged = mergeRoots({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: source.rootId,
      targetRootId: target.rootId,
      reason: 'Same risk root cause',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.target.status, 'pending');
    assert.equal(merged.target.severity, 'critical');
    assert.equal(merged.target.reopenHistory.at(-1).previousStatus, 'resolved');
    assert.equal(merged.target.reopenHistory.at(-1).newStatus, 'pending');
    assert.equal(merged.source.statusHistory.at(-1).previousStatus, 'pending');
    const gate = evaluateFindingsPassGate(
      getFindingsState({ stateDir, taskId: TASK_ID }).state
    );
    assert.equal(gate.pass, false);
    assert.ok(
      gate.blockers.some(
        (b) => b.type === 'unverified_significant_risk' && b.rootId === target.rootId
      )
    );
  });
});

test('explicit finding IDs keep idempotent replay and do not collide with later auto-generated IDs', () => {
  withSandbox((stateDir) => {
    const explicit = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        findingId: 'finding-1',
        title: 'Explicit finding',
        caseId: 'case-explicit-id',
        requirementIds: ['AC-1'],
        evidence: ['original evidence bytes'],
      },
    });
    assert.equal(explicit.ok, true);
    assert.equal(explicit.finding.findingId, 'finding-1');
    assert.equal(explicit.rootId, 'root-1');

    const auto = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        title: 'Auto finding',
        caseId: 'case-auto-id',
        requirementIds: ['AC-2'],
      },
    });
    assert.equal(auto.ok, true);
    assert.notEqual(auto.finding.findingId, 'finding-1');
    assert.equal(auto.finding.findingId, 'finding-2');
    assert.equal(auto.rootId, 'root-2');

    const replay = recordFinding({
      stateDir,
      taskId: TASK_ID,
      finding: {
        ...completeEvidence(),
        findingId: 'finding-1',
        title: 'Explicit finding',
        caseId: 'case-explicit-id',
        requirementIds: ['AC-1'],
        evidence: ['original evidence bytes'],
      },
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.reused, true);
    assert.equal(replay.finding.findingId, 'finding-1');
    assert.equal(replay.rootId, 'root-1');

    const state = getFindingsState({ stateDir, taskId: TASK_ID }).state;
    assert.deepEqual(state.findings['finding-1'].evidence, ['original evidence bytes']);
    assert.equal(state.findings['finding-1'].rootId, 'root-1');
    assert.equal(state.findings['finding-2'].rootId, 'root-2');
    assert.deepEqual(state.roots['root-1'].findings, ['finding-1']);
    assert.deepEqual(state.roots['root-2'].findings, ['finding-2']);
  });
});

test('a pending observation does not clear an unresolved confirmed root', () => {
  withSandbox((stateDir) => {
    const scope = { stateDir, taskId: TASK_ID };
    const confirmed = recordFinding({ ...scope, finding: completeEvidence() });
    assert.equal(confirmed.ok, true);

    const pending = recordFinding({
      ...scope,
      finding: completeEvidence({
        rootId: confirmed.rootId,
        caseId: 'case-login-adjacent',
        status: 'pending',
        reason: 'An adjacent case still needs verification',
      }),
    });
    assert.equal(pending.ok, true);
    const state = getFindingsState(scope).state;
    assert.equal(state.roots[confirmed.rootId].status, 'confirmed');
    assert.equal(state.roots[confirmed.rootId].statusHistory.at(-1).status, 'pending');
    assert.ok(evaluateFindingsPassGate(state).blockers.some((b) => b.type === 'confirmed_defect'));

    const resolved = recordFinding({
      ...scope,
      finding: completeEvidence({
        rootId: confirmed.rootId,
        status: 'resolved',
        reason: 'Independent replay now accepts valid input',
      }),
    });
    assert.equal(resolved.ok, true);
    assert.equal(evaluateFindingsPassGate(getFindingsState(scope).state).pass, true);
  });
});


test('ordinary findings survive reload and draft adjudication leaves the saved ledger unchanged', () => {
  withSandbox((stateDir) => {
    const key = { stateDir, taskId: TASK_ID };
    const first = recordFinding({
      ...key,
      finding: completeEvidence({ findingId: 'finding-17' }),
    });
    assert.equal(first.ok, true);
    const saved = getFindingsState(key).state;
    assert.deepEqual(Object.keys(saved.findings), ['finding-17']);
    const draft = structuredClone(saved);
    const second = applyRecordFinding(draft, completeEvidence({
      findingId: 'finding-19', title: 'Rejects another legitimate input', caseId: 'case-login-2',
    }), '2026-12-19T00:00:00.000Z');
    assert.equal(second.ok, true);
    assert.deepEqual(Object.keys(draft.findings), ['finding-17', 'finding-19']);
    assert.deepEqual(Object.keys(getFindingsState(key).state.findings), ['finding-17']);
  });
});
