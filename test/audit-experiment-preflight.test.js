import assert from 'node:assert/strict';
import test from 'node:test';
import { checkExperimentPreflight, createArmBudget } from '../scripts/audit-experiment/preflight.mjs';

const baseline = '1'.repeat(40);
const arms = () => ['A', 'B', 'C'].map(id => ({
  id,
  workspaceId: `synthetic-${id}`,
  baseline,
  tokenBoundsVerified: true,
  canaries: {
    writerOwnWriteAllowed: true,
    writerOutOfScopeWriteDenied: true,
    auditorOwnReadAllowed: true,
    auditorWriteDenied: true,
    blindReadDenied: true,
    historicalReportReadDenied: true,
    otherArmsReadDenied: ['A', 'B', 'C'].filter(other => other !== id),
  },
}));
const preflight = (items = arms(), tokenLimit = 50) =>
  checkExperimentPreflight({ baseline, arms: items, wallMs: 100, tokenLimit });

test('pre-freeze requires exact baselines, distinct workspaces and both peer denials', () => {
  assert.equal(preflight().mode, 'bounded');
  const items = arms();
  items[0].baseline = '2'.repeat(40);
  items[1].workspaceId = items[0].workspaceId;
  items[2].canaries.otherArmsReadDenied = ['A', 'A'];
  assert.deepEqual(preflight(items), {
    mode: 'blocked',
    policy: null,
    blockers: ['workspaces_not_distinct', 'A:baseline_mismatch', 'C:isolation_unverified'],
  });
});

test('unverified token bound is blocked unless the evaluator chooses exploratory explicitly', () => {
  const items = arms();
  items[1].tokenBoundsVerified = false;
  assert.deepEqual(preflight(items).blockers, ['B:token_bounds_unverified']);
  assert.deepEqual(checkExperimentPreflight({ baseline, arms: items, wallMs: 100 }).blockers,
    ['invalid_token_limit']);
  const result = preflight(items, null);
  assert.equal(result.mode, 'exploratory');
  assert.equal(createArmBudget(result.policy).status().chargedTokens, null);
});

test('reserve before dispatch and return only verified unused tokens', () => {
  const budget = createArmBudget(preflight().policy, { now: () => 0 });
  const reserve = (id, upperBoundTokens) => budget.reserve({ id, upperBoundTokens });
  assert.equal(reserve('missing').reason, 'token_bound_missing');
  assert.equal(reserve('first', 40).ok, true);
  assert.equal(reserve('second', 11).reason, 'token_limit');
  assert.equal(budget.settle('first', 20).ok, true);
  assert.equal(budget.settle('first', 1).reason, 'attempt_not_pending');
  assert.equal(reserve('first', 1).reason, 'invalid_attempt_id');
  assert.equal(reserve('second', 30).ok, true);
  assert.equal(budget.settle('second', undefined).reason, 'usage_unverified');
  assert.equal(reserve('third', 1).reason, 'token_limit');
  assert.deepEqual(budget.status(), {
    elapsedMs: 0, auditRequests: 0, chargedTokens: 50, pending: 0,
    unverifiedUsage: 1, observedTokens: 20, exceededBound: false,
  });
});

test('an actual usage above the purported provider bound stops further dispatch', () => {
  const budget = createArmBudget(preflight().policy);
  assert.ok(budget.reserve({ id: 'first', upperBoundTokens: 10 }).ok);
  assert.equal(budget.settle('first', 11).reason, 'token_bound_breached');
  assert.equal(budget.reserve({ id: 'second', upperBoundTokens: 1 }).reason, 'token_bound_breached');
  assert.equal(budget.status().exceededBound, true);
  assert.equal(budget.status().observedTokens, 11);
});

test('both wall and substantive audit caps independently prevent more dispatches', () => {
  let time = 12;
  const policy = preflight(arms(), null).policy;
  const budget = createArmBudget(policy, { now: () => time });
  for (let i = 0; i < 5; i++) assert.ok(budget.reserve({ id: `audit-${i}`, audit: true }).ok);
  assert.equal(budget.reserve({ id: 'audit-5', audit: true }).reason, 'audit_limit');
  assert.ok(budget.reserve({ id: 'other' }).ok);
  assert.ok(budget.settle('other', 6).ok);
  assert.equal(budget.status().observedTokens, 6);
  time = 112;
  assert.equal(budget.reserve({ id: 'late' }).reason, 'wall_limit');
  assert.equal(budget.status().pending, 5);
});
