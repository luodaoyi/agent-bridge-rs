import { assertValidTaskId, clone, getRecordPath, loadRecordState, resultError, uniqStrings } from './record-store.mjs';

export const FINDING_STATUSES = Object.freeze([
  'confirmed',
  'pending',
  'duplicate',
  'resolved',
  'rejected',
  'out_of_scope',
]);

const BLOCKING_TERMINAL = new Set(['resolved', 'rejected', 'out_of_scope']);

const FINDINGS_MAPS = ['roots', 'findings', 'cases', 'batches'];

export function normalizeFindingsMaps(state) {
  for (const key of FINDINGS_MAPS) {
    if (Object.getPrototypeOf(state[key]) !== null) {
      state[key] = Object.assign(Object.create(null), state[key]);
    }
  }
  return state;
}

export function isFindingsState(obj) {
  return Boolean(
    obj &&
      obj.schemaVersion === 1 &&
      typeof obj.taskId === 'string' &&
      Number.isInteger(obj.nextRootNumber) &&
      Number.isInteger(obj.nextFindingNumber) &&
      FINDINGS_MAPS.every((key) => obj[key] && typeof obj[key] === 'object' && !Array.isArray(obj[key])) &&
      typeof obj.updatedAt === 'string'
  );
}

export function createFindingsState(taskId) {
  assertValidTaskId(taskId);
  return {
    schemaVersion: 1,
    taskId,
    nextRootNumber: 1,
    nextFindingNumber: 1,
    roots: Object.create(null),
    findings: Object.create(null),
    cases: Object.create(null),
    batches: Object.create(null),
    updatedAt: new Date(0).toISOString(),
  };
}

export function getFindingsFile(stateDir, taskId) {
  return getRecordPath(stateDir, taskId, 'findings.json');
}

export function loadFindingsRecord(filePath, taskId) {
  const result = loadRecordState(filePath, {
    validator: isFindingsState,
    create: () => createFindingsState(taskId),
  });
  if (result.ok) normalizeFindingsMaps(result.state);
  return result;
}

export function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeEvidence(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => {
      if (typeof item === 'string') return item.trim().length > 0;
      return item !== null && typeof item === 'object' && Object.keys(item).length > 0;
    });
  }
  if (hasText(value)) return [value.trim()];
  if (value && typeof value === 'object' && Object.keys(value).length > 0) return [value];
  return [];
}

function normalizeRequirementIds(input) {
  const raw = Array.isArray(input.requirementIds)
    ? input.requirementIds
    : Array.isArray(input.requirementId)
      ? input.requirementId
      : input.requirementId
        ? [input.requirementId]
        : [];
  return uniqStrings(raw);
}

function normalizeFindingFields(input) {
  return {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    caseId: typeof input.caseId === 'string' ? input.caseId.trim() : '',
    requirementIds: normalizeRequirementIds(input),
    expected: typeof input.expected === 'string' ? input.expected.trim() : '',
    trigger: typeof input.trigger === 'string' ? input.trigger.trim() : String(input.triggerCondition || '').trim(),
    actual: typeof input.actual === 'string' ? input.actual.trim() : String(input.actualResult || '').trim(),
    impact: typeof input.impact === 'string' ? input.impact.trim() : '',
    evidence: normalizeEvidence(input.evidence),
  };
}

export function validateFindingEvidence(input) {
  const fields = normalizeFindingFields(input || {});
  const missing = [];
  if (!fields.title) missing.push('title');
  if (!fields.caseId) missing.push('caseId');
  if (fields.requirementIds.length === 0) missing.push('requirementIds');
  if (!fields.expected) missing.push('expected');
  if (!fields.trigger) missing.push('trigger');
  if (!fields.actual) missing.push('actual');
  if (!fields.impact) missing.push('impact');
  if (fields.evidence.length === 0) missing.push('evidence');
  return { ok: missing.length === 0, missing, fields };
}

export function caseKey(caseId) {
  return String(caseId || '').trim().toLowerCase();
}

export function titleKey(title) {
  return String(title || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function followRoot(state, rootId) {
  let current = rootId;
  const guard = new Set();
  while (current && state.roots[current]?.mergedInto && !guard.has(current)) {
    guard.add(current);
    current = state.roots[current].mergedInto;
  }
  return current;
}

function activeCaseRoots(state, caseId) {
  const key = caseKey(caseId);
  const entry = state.cases[key];
  const ids = entry ? entry.rootIds || [] : [];
  const out = [];
  for (const id of ids) {
    const rootId = followRoot(state, id);
    if (rootId && state.roots[rootId] && !out.includes(rootId)) out.push(rootId);
  }
  return out;
}

export function rootHistorySummary(state, rootId) {
  const root = state.roots[followRoot(state, rootId)];
  if (!root) return null;
  return {
    rootId: root.rootId,
    title: root.title,
    status: root.status,
    statusReason: root.statusReason,
    caseIds: [...root.caseIds],
    requirementIds: [...root.requirementIds],
    titles: clone(root.titles),
    mergedInto: root.mergedInto || null,
  };
}

export function registerCase(state, caseId, title, rootId, findingId, now) {
  const key = caseKey(caseId);
  const entry = state.cases[key] || { caseId, rootIds: [], titleHistory: [] };
  if (!entry.rootIds.includes(rootId)) entry.rootIds.push(rootId);
  const tKey = titleKey(title);
  const already = entry.titleHistory.some(
    (h) => h.rootId === rootId && titleKey(h.title) === tKey
  );
  if (!already) {
    entry.titleHistory.push({ title, rootId, findingId, at: now });
  }
  entry.caseId = entry.caseId || caseId;
  state.cases[key] = entry;
}

export function rootIsSignificant(root) {
  if (!root) return false;
  if (root.significant === true) return true;
  return ['significant', 'critical', 'major', 'high'].includes(
    String(root.severity || '').toLowerCase()
  );
}

function addFindingToRoot(state, root, finding, fields, status, reason, now) {
  root.findings = uniqStrings([...(root.findings || []), finding.findingId]);
  root.caseIds = uniqStrings([...(root.caseIds || []), fields.caseId]);
  root.requirementIds = uniqStrings([...(root.requirementIds || []), ...fields.requirementIds]);
  const tKey = titleKey(fields.title);
  if (!root.titles.some((h) => titleKey(h.title) === tKey)) {
    root.titles.push({ title: fields.title, findingId: finding.findingId, at: now });
  }
  if (root.titles.length > 0 && !root.title) root.title = fields.title;
  const keepsConfirmation = root.status === 'confirmed' && status === 'pending';
  if (!keepsConfirmation) {
    root.evidence = {
      expected: fields.expected,
      trigger: fields.trigger,
      actual: fields.actual,
      impact: fields.impact,
      evidence: clone(fields.evidence),
    };
  }
  if (finding.significant === true) root.significant = true;
  if (finding.severity) root.severity = finding.severity;

  if (status !== 'duplicate') {
    const previousStatus = root.status;
    const reopening =
      BLOCKING_TERMINAL.has(previousStatus) && (status === 'confirmed' || status === 'pending');
    if (!keepsConfirmation) {
      root.status = status;
      root.statusReason = reason;
    }
    root.statusHistory.push({
      status,
      reason,
      findingId: finding.findingId,
      at: now,
      previousStatus,
    });
    if (reopening) {
      root.reopenHistory.push({
        previousStatus,
        newStatus: status,
        reason,
        findingId: finding.findingId,
        at: now,
      });
    }
  }
  root.updatedAt = now;
  registerCase(state, fields.caseId, fields.title, root.rootId, finding.findingId, now);
}

export function applyRecordFinding(state, input, now) {
  normalizeFindingsMaps(state);
  const status = String(input.status || '');
  if (!FINDING_STATUSES.includes(status)) {
    return resultError('INVALID_STATUS', { allowedStatuses: [...FINDING_STATUSES] });
  }
  if (!hasText(input.reason)) {
    return resultError('REASON_REQUIRED');
  }
  const validation = validateFindingEvidence(input);
  if (!validation.ok) {
    return resultError('INCOMPLETE_EVIDENCE', { missing: validation.missing });
  }
  const fields = validation.fields;

  if (input.findingId && state.findings[input.findingId]) {
    const existing = state.findings[input.findingId];
    return { ok: true, reused: true, finding: clone(existing), rootId: existing.rootId };
  }

  let targetRootId = null;
  const explicitRootId =
    input.rootId || (status === 'duplicate' ? input.duplicateOf || null : null);

  if (explicitRootId) {
    targetRootId = followRoot(state, String(explicitRootId));
    if (!state.roots[targetRootId]) {
      return resultError('ROOT_NOT_FOUND', { rootId: explicitRootId });
    }
  } else {
    const caseMatches = activeCaseRoots(state, fields.caseId);
    if (status === 'duplicate') {
      if (caseMatches.length !== 1) {
        return resultError('DUPLICATE_TARGET_REQUIRED', {
          candidates: caseMatches.map((id) => rootHistorySummary(state, id)),
        });
      }
      targetRootId = caseMatches[0];
    } else if (caseMatches.length > 0) {
      if (!input.historyChecked) {
        return resultError('HISTORY_CHECK_REQUIRED', {
          caseId: fields.caseId,
          titleChanged: !caseMatches.some((id) =>
            state.roots[id].titles.some((h) => titleKey(h.title) === titleKey(fields.title))
          ),
          history: caseMatches.map((id) => rootHistorySummary(state, id)),
        });
      }
      if (!hasText(input.newRootReason)) {
        return resultError('NEW_ROOT_REASON_REQUIRED', {
          history: caseMatches.map((id) => rootHistorySummary(state, id)),
        });
      }
    }
  }

  let findingId;
  if (input.findingId) {
    findingId = input.findingId;
    const explicitNumber = /^finding-(\d+)$/.exec(findingId);
    if (explicitNumber) {
      state.nextFindingNumber = Math.max(
        state.nextFindingNumber,
        Number(explicitNumber[1]) + 1
      );
    }
  } else {
    do {
      findingId = `finding-${state.nextFindingNumber}`;
      state.nextFindingNumber += 1;
    } while (state.findings[findingId]);
  }

  let root = targetRootId ? state.roots[targetRootId] : null;
  if (!root) {
    const rootId = `root-${state.nextRootNumber}`;
    state.nextRootNumber += 1;
    root = {
      rootId,
      title: fields.title,
      status: status === 'duplicate' ? 'pending' : status,
      statusReason: input.reason,
      significant: input.significant === true,
      severity: input.severity || null,
      caseIds: [],
      requirementIds: [],
      aliases: [],
      titles: [],
      findings: [],
      evidence: null,
      statusHistory: [],
      reopenHistory: [],
      mergeHistory: [],
      repairBatches: [],
      mergedFrom: [],
      mergedInto: null,
      createdAt: now,
      updatedAt: now,
    };
    state.roots[rootId] = root;
    targetRootId = rootId;
  }

  const finding = {
    findingId,
    rootId: root.rootId,
    title: fields.title,
    caseId: fields.caseId,
    requirementIds: clone(fields.requirementIds),
    expected: fields.expected,
    trigger: fields.trigger,
    actual: fields.actual,
    impact: fields.impact,
    evidence: clone(fields.evidence),
    status,
    reason: String(input.reason).trim(),
    significant: input.significant === true || rootIsSignificant({ severity: input.severity }),
    severity: input.severity || null,
    newRootReason: hasText(input.newRootReason) ? input.newRootReason.trim() : null,
    historyChecked: input.historyChecked === true,
    createdAt: now,
    updatedAt: now,
  };
  state.findings[findingId] = finding;
  addFindingToRoot(state, root, finding, fields, status, finding.reason, now);
  state.updatedAt = now;
  return {
    ok: true,
    reused: false,
    rootId: root.rootId,
    finding: clone(finding),
    root: clone(root),
  };
}
