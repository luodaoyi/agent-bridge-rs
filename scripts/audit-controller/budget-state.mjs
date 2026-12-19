import {
  assertValidTaskId,
  clone,
  getRecordPath,
  loadRecordState,
  nowIso,
  resultError,
  saveRecordState,
  uniqStrings,
  withTaskLock,
} from './record-store.mjs';

export const DEFAULT_LIMITS = Object.freeze({
  maxNormalAudits: 3,
  maxTotalAudits: 5,
  maxFixAttemptsPerRootCause: 2,
  maxDesignReviews: 1,
  maxNoGainBatches: 2,
  maxCommunicationRecoveries: 2,
});

export const GAIN_TYPES = Object.freeze([
  'fixed_confirmed_error',
  'restored_legitimate_behavior',
  'executable_corrected_coverage',
  'verified_simplification',
]);

export const REQUEST_KINDS = new Set(['normal', 'design_review', 'final']);
export const TERMINAL_REQUEST_STATUSES = new Set(['completed', 'invalid', 'recovery_exhausted']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function isBudgetState(obj) {
  return Boolean(
    obj &&
      obj.schemaVersion === 1 &&
      typeof obj.taskId === 'string' &&
      isRecord(obj.limits) &&
      Object.keys(DEFAULT_LIMITS).every(
        (key) => Object.hasOwn(obj.limits, key) && isCount(obj.limits[key])
      ) &&
      obj.audits &&
      isCount(obj.audits.usedTotal) &&
      isCount(obj.audits.usedNormal) &&
      isCount(obj.audits.usedDesignReviews) &&
      obj.audits.designReview &&
      typeof obj.audits.designReview.used === 'boolean' &&
      isRecord(obj.audits.requests) &&
      Array.isArray(obj.audits.order) &&
      isRecord(obj.roots) &&
      isRecord(obj.batches) &&
      isRecord(obj.mergedRoots) &&
      (obj.consecutiveNoGainBatches === undefined || isCount(obj.consecutiveNoGainBatches)) &&
      Array.isArray(obj.unresolved) &&
      Number.isInteger(obj.unresolvedSeq) &&
      typeof obj.updatedAt === 'string'
  );
}

export function createBudgetState(taskId, limits = {}) {
  assertValidTaskId(taskId);
  return {
    schemaVersion: 1,
    taskId,
    limits: { ...DEFAULT_LIMITS, ...limits },
    audits: {
      usedTotal: 0,
      usedNormal: 0,
      usedDesignReviews: 0,
      designReview: {
        used: false,
        required: false,
        early: false,
        triggerRootId: null,
        triggerReason: null,
        triggeredAt: null,
        requestId: null,
      },
      requests: Object.create(null),
      order: [],
    },
    roots: Object.create(null),
    batches: Object.create(null),
    consecutiveNoGainBatches: 0,
    mergedRoots: Object.create(null),
    unresolved: [],
    unresolvedSeq: 0,
    updatedAt: new Date(0).toISOString(),
  };
}

export function createRootAccount(rootId) {
  return {
    rootId,
    validatedBatchIds: [],
    localAttempts: 0,
    consecutiveNoGain: 0,
    locked: false,
    lockReason: null,
    gains: [],
    noGainHistory: [],
    regressions: [],
    alternate: {
      used: false,
      failed: false,
      batchId: null,
      evidence: null,
    },
    createdAt: null,
    updatedAt: null,
  };
}

export function getBudgetFile(stateDir, taskId) {
  return getRecordPath(stateDir, taskId, 'budget.json');
}

export function readBudget(stateDir, taskId, limits = {}) {
  const loaded = loadRecordState(getBudgetFile(stateDir, taskId), {
    validator: isBudgetState,
    create: () => createBudgetState(taskId, limits),
  });
  if (!loaded.ok) return loaded;
  if (loaded.created) return isBudgetState(loaded.state) ? loaded : resultError('INVALID_BUDGET_LIMITS');
  const { state } = loaded;
  // JSON parsing recreates ordinary objects. Restore dictionary semantics before using any ID.
  state.audits.requests = Object.assign(Object.create(null), state.audits.requests);
  for (const key of ['roots', 'batches', 'mergedRoots']) {
    state[key] = Object.assign(Object.create(null), state[key]);
  }
  return loaded;
}

export function hasContent(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

export function resolveRootId(state, rootId) {
  let current = String(rootId || '');
  const seen = new Set();
  while (state.mergedRoots[current] && !seen.has(current)) {
    seen.add(current);
    current = state.mergedRoots[current];
  }
  return current;
}

export function ensureRoot(state, rootId, at) {
  const id = resolveRootId(state, rootId);
  if (!state.roots[id]) {
    state.roots[id] = { ...createRootAccount(id), createdAt: at, updatedAt: at };
  }
  return state.roots[id];
}

export function classifyGain(gain) {
  if (!gain || typeof gain !== 'object') {
    return { gain: false, type: null, reason: 'missing_gain_evidence' };
  }
  const type = String(gain.type || '');
  if (!GAIN_TYPES.includes(type)) {
    return { gain: false, type: type || null, reason: 'unsupported_gain_type' };
  }
  if (gain.observed !== true) {
    return { gain: false, type, reason: 'gain_not_observed' };
  }
  if (!hasContent(gain.evidence)) {
    return { gain: false, type, reason: 'gain_evidence_missing' };
  }
  if (type === 'verified_simplification' && gain.noRegression !== true) {
    return { gain: false, type, reason: 'simplification_regressed' };
  }
  return { gain: true, type, evidence: clone(gain.evidence), reason: 'verified_gain' };
}

export function validateAlternateEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object') {
    return { ok: false, missing: ['oldAssumption', 'deletedLogic', 'validation'] };
  }
  const missing = [];
  if (!hasContent(evidence.oldAssumption)) missing.push('oldAssumption');
  const deletion = evidence.deletedLogic ?? evidence.deletionPlan ?? evidence.deletions;
  if (!hasContent(deletion)) missing.push('deletedLogic');
  if (!hasContent(evidence.validation)) missing.push('validation');
  return { ok: missing.length === 0, missing };
}

export function alternateEvidenceFor(evidence, rootId) {
  if (!evidence || typeof evidence !== 'object') return null;
  if (Object.hasOwn(evidence, rootId) && evidence[rootId] && typeof evidence[rootId] === 'object') {
    return evidence[rootId];
  }
  return evidence;
}

export function normalizeUnresolved(state, items, sourceRequestId, at) {
  for (const raw of Array.isArray(items) ? items : items ? [items] : []) {
    const item =
      typeof raw === 'string'
        ? { text: raw.trim() }
        : raw && typeof raw === 'object'
          ? clone(raw)
          : null;
    if (!item) continue;
    const text = String(item.text ?? item.description ?? item.summary ?? '').trim();
    if (!text && !item.id) continue;
    let id = item.id;
    if (!id) {
      do {
        state.unresolvedSeq += 1;
        id = `unresolved-${state.unresolvedSeq}`;
      } while (state.unresolved.some((u) => u.id === id));
    }
    if (state.unresolved.some((u) => u.id === id)) continue;
    state.unresolved.push({
      ...item,
      id,
      text: text || String(item.id),
      status: item.status || 'open',
      sourceRequestId: sourceRequestId || item.sourceRequestId || null,
      recordedAt: at,
    });
  }
}

export function requestedBudgetError(state, kind) {
  const { limits, audits } = state;
  if (audits.usedTotal >= limits.maxTotalAudits) {
    return resultError('TOTAL_AUDIT_BUDGET_EXHAUSTED', {
      usedTotal: audits.usedTotal,
      maxTotalAudits: limits.maxTotalAudits,
    });
  }
  if (kind === 'normal' && audits.designReview.required) {
    return resultError('DESIGN_REVIEW_REQUIRED');
  }
  if (kind === 'normal' && audits.usedNormal >= limits.maxNormalAudits) {
    return resultError('NORMAL_AUDIT_BUDGET_EXHAUSTED', {
      usedNormal: audits.usedNormal,
      maxNormalAudits: limits.maxNormalAudits,
    });
  }
  if (kind === 'design_review') {
    if (audits.designReview.used || audits.usedDesignReviews >= limits.maxDesignReviews) {
      return resultError('DESIGN_REVIEW_ALREADY_USED', {
        maxDesignReviews: limits.maxDesignReviews,
      });
    }
  }
  return null;
}
