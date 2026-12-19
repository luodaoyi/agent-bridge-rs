import {
  clone,
  loadRecordState,
  nowIso,
  resultError,
  saveRecordState,
  uniqStrings,
  withTaskLock,
} from './record-store.mjs';
import {
  FINDING_STATUSES,
  applyRecordFinding,
  caseKey,
  createFindingsState,
  followRoot,
  getFindingsFile,
  hasText,
  isFindingsState,
  registerCase,
  rootHistorySummary,
  rootIsSignificant,
  titleKey,
  validateFindingEvidence,
} from './findings-state.mjs';

export { FINDING_STATUSES, validateFindingEvidence };

const BLOCKING_TERMINAL = new Set(['resolved', 'rejected', 'out_of_scope']);

export function recordFinding({ stateDir, taskId, finding, now = null }) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getFindingsFile(stateDir, taskId);
    const loaded = loadRecordState(filePath, {
      validator: isFindingsState,
      create: () => createFindingsState(taskId),
    });
    if (!loaded.ok) return loaded;
    const state = loaded.state;
    const result = applyRecordFinding(state, finding || {}, nowIso(now));
    if (result.ok && !result.reused) saveRecordState(filePath, state, isFindingsState);
    return result;
  });
}

export function lookupFindingHistory({ stateDir, taskId, caseId = '', title = '', requirementIds = [] }) {
  const filePath = getFindingsFile(stateDir, taskId);
  const loaded = loadRecordState(filePath, {
    validator: isFindingsState,
    create: () => createFindingsState(taskId),
  });
  if (!loaded.ok) return loaded;
  const state = loaded.state;
  const matches = new Map();
  const add = (rawId, matchedBy) => {
    const rootId = followRoot(state, rawId);
    const root = state.roots[rootId];
    if (!root) return;
    const existing = matches.get(rootId) || {
      rootId,
      status: root.status,
      statusReason: root.statusReason,
      title: root.title,
      matchedBy: [],
      titles: clone(root.titles),
    };
    if (!existing.matchedBy.includes(matchedBy)) existing.matchedBy.push(matchedBy);
    matches.set(rootId, existing);
  };
  const key = caseKey(caseId);
  if (key) {
    for (const id of state.cases[key]?.rootIds || []) add(id, 'case');
    for (const root of Object.values(state.roots)) {
      if ((root.caseIds || []).some((c) => caseKey(c) === key)) add(root.rootId, 'case');
    }
  }
  const tKey = titleKey(title);
  if (tKey) {
    for (const root of Object.values(state.roots)) {
      if ((root.titles || []).some((h) => titleKey(h.title) === tKey)) add(root.rootId, 'title');
      if (titleKey(root.title) === tKey) add(root.rootId, 'title');
    }
  }
  const reqs = uniqStrings(requirementIds);
  for (const req of reqs) {
    for (const root of Object.values(state.roots)) {
      if ((root.requirementIds || []).includes(req)) add(root.rootId, 'requirement');
    }
  }
  return { ok: true, matches: Array.from(matches.values()) };
}

export function mergeRoots({
  stateDir,
  taskId,
  sourceRootId,
  targetRootId,
  reason,
  now = null,
}) {
  if (!hasText(reason)) return resultError('REASON_REQUIRED');
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getFindingsFile(stateDir, taskId);
    const loaded = loadRecordState(filePath, {
      validator: isFindingsState,
      create: () => createFindingsState(taskId),
    });
    if (!loaded.ok) return loaded;
    const state = loaded.state;
    const at = nowIso(now);
    const sourceId = followRoot(state, sourceRootId);
    const targetId = followRoot(state, targetRootId);
    if (!state.roots[sourceId]) return resultError('ROOT_NOT_FOUND', { rootId: sourceRootId });
    if (!state.roots[targetId]) return resultError('ROOT_NOT_FOUND', { rootId: targetRootId });
    if (sourceId === targetId) return resultError('SAME_ROOT');
    const source = state.roots[sourceId];
    const target = state.roots[targetId];

    target.caseIds = uniqStrings([...(target.caseIds || []), ...(source.caseIds || [])]);
    target.requirementIds = uniqStrings([
      ...(target.requirementIds || []),
      ...(source.requirementIds || []),
    ]);
    target.findings = uniqStrings([...(target.findings || []), ...(source.findings || [])]);
    target.titles = [...target.titles];
    for (const item of source.titles || []) {
      if (!target.titles.some((h) => titleKey(h.title) === titleKey(item.title))) {
        target.titles.push(clone(item));
      }
    }
    const mergedBatchIds = uniqStrings([
      ...(target.repairBatches || []),
      ...(source.repairBatches || []),
    ]);
    target.repairBatches = mergedBatchIds;

    for (const batch of Object.values(state.batches)) {
      if (!batch.rootIds.includes(sourceId)) continue;
      const mapped = batch.rootIds.map((id) => (id === sourceId ? targetId : id));
      batch.rootIds = uniqStrings(mapped);
      batch.updatedAt = at;
    }
    for (const batchId of source.repairBatches || []) {
      if (state.batches[batchId] && !state.batches[batchId].rootIds.includes(targetId)) {
        state.batches[batchId].rootIds.push(targetId);
      }
    }

    const targetPreviousStatus = target.status;
    const sourcePreviousStatus = source.status;
    if (source.significant === true) target.significant = true;
    if (rootIsSignificant(source) && !rootIsSignificant({ severity: target.severity })) {
      target.severity = source.severity || target.severity;
    }
    let nextStatus = targetPreviousStatus;
    if (sourcePreviousStatus === 'confirmed' && targetPreviousStatus !== 'confirmed') {
      nextStatus = 'confirmed';
    } else if (
      sourcePreviousStatus === 'pending' &&
      rootIsSignificant(source) &&
      BLOCKING_TERMINAL.has(targetPreviousStatus)
    ) {
      nextStatus = 'pending';
    }
    if (nextStatus !== targetPreviousStatus) {
      target.status = nextStatus;
      target.statusReason = `reopened by merge: ${reason}`;
      target.statusHistory.push({
        status: nextStatus,
        reason: target.statusReason,
        findingId: null,
        at,
        previousStatus: targetPreviousStatus,
      });
      if (BLOCKING_TERMINAL.has(targetPreviousStatus)) {
        target.reopenHistory.push({
          previousStatus: targetPreviousStatus,
          newStatus: nextStatus,
          reason: target.statusReason,
          findingId: null,
          at,
        });
      }
    }
    target.mergedFrom = uniqStrings([...(target.mergedFrom || []), sourceId]);
    target.mergeHistory.push({
      sourceRootId: sourceId,
      reason: String(reason).trim(),
      dedupedBatchIds: clone(mergedBatchIds),
      at,
    });
    target.updatedAt = at;

    source.status = 'duplicate';
    source.statusReason = `merged into ${targetId}: ${String(reason).trim()}`;
    source.mergedInto = targetId;
    source.mergeHistory.push({
      targetRootId: targetId,
      reason: String(reason).trim(),
      at,
    });
    source.statusHistory.push({
      status: 'duplicate',
      reason: source.statusReason,
      findingId: null,
      at,
      previousStatus: sourcePreviousStatus,
    });
    source.updatedAt = at;

    for (const caseId of target.caseIds) {
      registerCase(state, caseId, target.title, targetId, null, at);
      const key = caseKey(caseId);
      const entry = state.cases[key];
      if (entry && entry.rootIds.includes(sourceId)) {
        entry.rootIds = uniqStrings(entry.rootIds.map((id) => (id === sourceId ? targetId : id)));
      }
    }
    state.updatedAt = at;
    saveRecordState(filePath, state, isFindingsState);
    return {
      ok: true,
      sourceRootId: sourceId,
      targetRootId: targetId,
      dedupedBatchIds: clone(mergedBatchIds),
      target: clone(target),
      source: clone(source),
    };
  });
}

export function reopenRoot({ stateDir, taskId, rootId, reason, finding = null, now = null }) {
  if (!hasText(reason)) return resultError('REASON_REQUIRED');
  if (finding) {
    return recordFinding({
      stateDir,
      taskId,
      now,
      finding: {
        ...finding,
        rootId,
        status: finding.status || 'confirmed',
        reason: finding.reason || reason,
      },
    });
  }
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getFindingsFile(stateDir, taskId);
    const loaded = loadRecordState(filePath, {
      validator: isFindingsState,
      create: () => createFindingsState(taskId),
    });
    if (!loaded.ok) return loaded;
    const state = loaded.state;
    const id = followRoot(state, rootId);
    const root = state.roots[id];
    if (!root) return resultError('ROOT_NOT_FOUND', { rootId });
    const at = nowIso(now);
    const previousStatus = root.status;
    root.status = 'confirmed';
    root.statusReason = String(reason).trim();
    root.statusHistory.push({
      status: 'confirmed',
      reason: root.statusReason,
      findingId: null,
      at,
      previousStatus,
    });
    root.reopenHistory.push({
      previousStatus,
      newStatus: 'confirmed',
      reason: root.statusReason,
      findingId: null,
      at,
    });
    root.updatedAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isFindingsState);
    return { ok: true, rootId: root.rootId, root: clone(root) };
  });
}

export function beginRepairBatch({
  stateDir,
  taskId,
  batchId,
  rootIds = [],
  findingIds = [],
  snapshotBefore = null,
  description = '',
  now = null,
}) {
  if (!hasText(batchId)) return resultError('BATCH_ID_REQUIRED');
  const uniqueRootIds = uniqStrings(rootIds);
  if (uniqueRootIds.length === 0) return resultError('ROOT_IDS_REQUIRED');
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getFindingsFile(stateDir, taskId);
    const loaded = loadRecordState(filePath, {
      validator: isFindingsState,
      create: () => createFindingsState(taskId),
    });
    if (!loaded.ok) return loaded;
    const state = loaded.state;
    const at = nowIso(now);
    if (state.batches[batchId]) {
      return { ok: true, reused: true, batch: clone(state.batches[batchId]) };
    }
    const roots = [];
    for (const rawId of uniqueRootIds) {
      const id = followRoot(state, rawId);
      const root = state.roots[id];
      if (!root) return resultError('ROOT_NOT_FOUND', { rootId: rawId });
      if (root.status !== 'confirmed') {
        return resultError('ROOT_NOT_CONFIRMED', {
          rootId: root.rootId,
          status: root.status,
        });
      }
      if (!roots.includes(root)) roots.push(root);
    }
    const normalizedRootIds = roots.map((r) => r.rootId);
    const blockingBatches = [];
    for (const batch of Object.values(state.batches)) {
      if (
        batch.status === 'pending_validation' &&
        batch.rootIds.some((id) => normalizedRootIds.includes(followRoot(state, id)))
      ) {
        blockingBatches.push(batch.batchId);
      }
    }
    if (blockingBatches.length > 0) {
      return resultError('PENDING_VALIDATION', {
        blockingBatches,
        message: 'Complete validation of the interrupted repair batch before dispatching another repair.',
      });
    }
    const batch = {
      batchId,
      rootIds: normalizedRootIds,
      findingIds: uniqStrings(findingIds),
      snapshotBefore,
      description: hasText(description) ? description.trim() : '',
      status: 'pending_validation',
      interrupted: false,
      interruptedReason: null,
      validation: null,
      createdAt: at,
      updatedAt: at,
    };
    state.batches[batchId] = batch;
    for (const root of roots) {
      if (!root.repairBatches.includes(batchId)) root.repairBatches.push(batchId);
      root.updatedAt = at;
    }
    state.updatedAt = at;
    saveRecordState(filePath, state, isFindingsState);
    return { ok: true, reused: false, batch: clone(batch) };
  });
}

export function markRepairBatchInterrupted({ stateDir, taskId, batchId, reason = '', now = null }) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getFindingsFile(stateDir, taskId);
    const loaded = loadRecordState(filePath, {
      validator: isFindingsState,
      create: () => createFindingsState(taskId),
    });
    if (!loaded.ok) return loaded;
    const state = loaded.state;
    const batch = state.batches[batchId];
    if (!batch) return resultError('BATCH_NOT_FOUND', { batchId });
    if (batch.status !== 'pending_validation') {
      return resultError('BATCH_ALREADY_VALIDATED', { batchId });
    }
    const at = nowIso(now);
    batch.interrupted = true;
    batch.interruptedReason = hasText(reason) ? reason.trim() : 'interrupted';
    batch.updatedAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isFindingsState);
    return { ok: true, batch: clone(batch) };
  });
}

export function completeRepairBatchValidation({
  stateDir,
  taskId,
  batchId,
  validation = null,
  now = null,
}) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getFindingsFile(stateDir, taskId);
    const loaded = loadRecordState(filePath, {
      validator: isFindingsState,
      create: () => createFindingsState(taskId),
    });
    if (!loaded.ok) return loaded;
    const state = loaded.state;
    const batch = state.batches[batchId];
    if (!batch) return resultError('BATCH_NOT_FOUND', { batchId });
    if (batch.status === 'validated') {
      return { ok: true, reused: true, batch: clone(batch) };
    }
    const at = nowIso(now);
    batch.status = 'validated';
    batch.validation = clone(validation);
    batch.validatedAt = at;
    batch.updatedAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isFindingsState);
    return { ok: true, reused: false, batch: clone(batch) };
  });
}

export function evaluateFindingsPassGate(state) {
  const blockers = [];
  for (const root of Object.values(state.roots || {})) {
    if (root.mergedInto) continue;
    if (root.status === 'confirmed') {
      blockers.push({
        type: 'confirmed_defect',
        rootId: root.rootId,
        reason: root.statusReason,
      });
    } else if (root.status === 'pending' && rootIsSignificant(root)) {
      blockers.push({
        type: 'unverified_significant_risk',
        rootId: root.rootId,
        reason: root.statusReason,
      });
    }
  }
  for (const batch of Object.values(state.batches || {})) {
    if (batch.status === 'pending_validation') {
      blockers.push({
        type: 'pending_validation',
        batchId: batch.batchId,
        rootIds: [...batch.rootIds],
        interrupted: batch.interrupted === true,
      });
    }
  }
  return { ok: true, pass: blockers.length === 0, blockers };
}

export function getFindingsState({ stateDir, taskId }) {
  const filePath = getFindingsFile(stateDir, taskId);
  const loaded = loadRecordState(filePath, {
    validator: isFindingsState,
    create: () => createFindingsState(taskId),
  });
  if (!loaded.ok) return loaded;
  return {
    ok: true,
    state: clone(loaded.state),
    passGate: evaluateFindingsPassGate(loaded.state),
  };
}
