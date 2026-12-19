// Evaluator-side only; never give subjects this plan or evaluator receipts.
import { performance } from 'node:perf_hooks';

const ARMS = ['A', 'B', 'C'];
const CANARIES = [
  'writerOwnWriteAllowed',
  'writerOutOfScopeWriteDenied',
  'auditorOwnReadAllowed',
  'auditorWriteDenied',
  'blindReadDenied',
  'historicalReportReadDenied',
];
const SHA = /^[0-9a-f]{40}$/;
const MAX_AUDITS = 5;

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

// These are receipts supplied by the independent evaluator, not by the
// workers. A validated receipt shape does not itself provide isolation.
export function checkExperimentPreflight({ baseline, arms, wallMs, tokenLimit }) {
  const blockers = [];
  const strictTokens = positiveInteger(tokenLimit);
  if (!SHA.test(baseline ?? '')) blockers.push('invalid_baseline');
  if (!positiveInteger(wallMs)) blockers.push('invalid_wall_limit');
  if (tokenLimit !== null && !strictTokens) blockers.push('invalid_token_limit');

  if (!Array.isArray(arms) || arms.length !== ARMS.length ||
      !ARMS.every(id => arms.filter(arm => arm?.id === id).length === 1)) {
    blockers.push('invalid_arms');
  } else {
    const workspaces = arms.map(arm => arm.workspaceId);
    if (workspaces.some(id => typeof id !== 'string' || !id) ||
        new Set(workspaces).size !== ARMS.length) {
      blockers.push('workspaces_not_distinct');
    }
    for (const arm of arms) {
      if (arm.baseline !== baseline) blockers.push(`${arm.id}:baseline_mismatch`);
      const checks = arm.canaries;
      const otherArms = ARMS.filter(id => id !== arm.id);
      if (!checks || !CANARIES.every(key => checks[key] === true) ||
          !Array.isArray(checks.otherArmsReadDenied) ||
          checks.otherArmsReadDenied.length !== otherArms.length ||
          !otherArms.every(id => checks.otherArmsReadDenied.includes(id))) {
        blockers.push(`${arm.id}:isolation_unverified`);
      }
      if (strictTokens && arm.tokenBoundsVerified !== true) {
        blockers.push(`${arm.id}:token_bounds_unverified`);
      }
    }
  }

  return {
    blockers,
    policy: blockers.length ? null : Object.freeze({ wallMs, tokenLimit, maxAudits: MAX_AUDITS }),
    mode: blockers.length ? 'blocked' : strictTokens ? 'bounded' : 'exploratory',
  };
}

// One serialized evaluator owns one budget per arm; IDs identify provider
// attempts, not logical tasks. Restarting this object must not resume an arm.
export function createArmBudget(policy, { now = () => performance.now() } = {}) {
  if (!policy || !positiveInteger(policy.wallMs) || policy.maxAudits !== MAX_AUDITS ||
      (policy.tokenLimit !== null && !positiveInteger(policy.tokenLimit))) {
    throw new TypeError('A checked experiment policy is required');
  }
  const started = now();
  const wallMs = policy.wallMs;
  const tokenLimit = policy.tokenLimit;
  const attempts = new Map();
  const bounded = tokenLimit !== null;
  let auditRequests = 0;
  let chargedTokens = 0;
  let unverifiedUsage = 0;
  let observedTokens = 0;
  let pending = 0;
  let exceededBound = false;
  const elapsed = () => now() - started;
  const reject = reason => ({ ok: false, reason });

  return {
    reserve({ id, audit = false, upperBoundTokens }) {
      if (exceededBound) return reject('token_bound_breached');
      const elapsedMs = elapsed();
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= wallMs) return reject('wall_limit');
      if (typeof id !== 'string' || !id || attempts.has(id)) return reject('invalid_attempt_id');
      if (audit && auditRequests === MAX_AUDITS) return reject('audit_limit');
      if (bounded && !positiveInteger(upperBoundTokens)) return reject('token_bound_missing');
      if (bounded && upperBoundTokens > tokenLimit - chargedTokens) return reject('token_limit');

      attempts.set(id, { upperBoundTokens, settled: false });
      if (audit) auditRequests++;
      if (bounded) chargedTokens += upperBoundTokens;
      pending++;
      return { ok: true };
    },
    settle(id, actualTokens) {
      const attempt = attempts.get(id);
      if (!attempt || attempt.settled) return reject('attempt_not_pending');
      attempt.settled = true;
      pending--;
      if (!Number.isSafeInteger(actualTokens) || actualTokens < 0) {
        unverifiedUsage++;
        // No receipt: the reservation remains charged; never refund a guess.
        return reject('usage_unverified');
      }
      observedTokens += actualTokens;
      if (bounded) {
        if (actualTokens > attempt.upperBoundTokens) {
          exceededBound = true;
          return reject('token_bound_breached');
        }
        chargedTokens -= attempt.upperBoundTokens - actualTokens;
      }
      return { ok: true };
    },
    status() {
      return {
        elapsedMs: elapsed(),
        auditRequests,
        chargedTokens: bounded ? chargedTokens : null,
        pending,
        unverifiedUsage,
        observedTokens,
        exceededBound,
      };
    },
  };
}
