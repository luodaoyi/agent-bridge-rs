import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync, statSync } from 'node:fs';
import { inspectGitRepo, isCredentialPath, matchesScope, readRegularFileWithDigest } from './git-baseline.mjs';
import * as budget from './budget.mjs';
import * as findings from './findings.mjs';
import { applyRecordFinding, followRoot } from './findings-state.mjs';
import { ensureRoot, getBudgetFile, isBudgetState, readBudget } from './budget-state.mjs';
import { withTaskLock, saveRecordState } from './record-store.mjs';
import { checkValidationPass } from './validation.mjs';
import { validateRoleConfig } from './bridge-support.mjs';
import { normalizeCases } from './validation-contracts.mjs';
import { createTask } from './tasks.mjs';

export function requireThat(condition, reason) {
  if (!condition) throw new Error(reason);
}
export function checked(result) {
  requireThat(result.ok, result.errorCode || result.reason || result.message || 'Invalid record');
  return result;
}
export const text = value => typeof value === 'string' && Boolean(value.trim());

export function resolveBridgeBin(configured, env = process.env, home = homedir()) {
  const override = configured ?? env.AGENT_BRIDGE_BIN ?? env.AGENT_BRIDGE_BINARY;
  if (override !== undefined) {
    requireThat(text(override), 'Invalid Bridge executable path');
    return resolve(override);
  }
  const name = process.platform === 'win32' ? 'agent-bridge.exe' : 'agent-bridge';
  const native = resolve(env.AGENT_BRIDGE_HOME || join(home, '.agent-bridge'), 'bin', name);
  return statSync(native, { throwIfNoEntry: false })?.isFile() ? native : name;
}

export function workerSelection(role, selection) {
  const info = checked(validateRoleConfig({ [role]: selection }, role));
  requireThat(Object.keys(selection).every(k => ['model', 'reasoning', 'worker'].includes(k)),
    'Unsupported worker selection field');
  requireThat(/^[^\s/]+(?:\/[^\s/]+)+$/.test(info.configuredModel.trim()), 'Require explicit provider/model selector');
  return { model: info.configuredModel, reasoning: info.configuredReasoning };
}

export function createManaged({ config, stateDir, repoDir, title, roles = {}, limits = {}, bridgeBin = config.bridgeBin,
  identityDecision = config.identityDecision }) {
  const { goal, acceptance, readPaths, writePaths = [], cases } = config;
  requireThat(text(goal) && Array.isArray(readPaths) && readPaths.length && Array.isArray(writePaths) &&
    [...readPaths, ...writePaths].every(text) && Array.isArray(acceptance) && acceptance.length && Array.isArray(cases),
    'Missing task contract');
  const selectors = {};
  for (const role of ['implementer', 'auditor']) {
    const selection = { ...config.roles?.[role], ...roles[role] };
    selectors[role] = workerSelection(role, selection);
  }
  const caps = { maxTotalRounds: 5, maxAuditRounds: 3, maxFixAttemptsPerRootCause: 2 };
  const frozen = { ...caps, ...config.limits, ...limits };
  for (const [name, value] of Object.entries(frozen)) {
    requireThat(Number.isInteger(value) && value > 0 && value <= caps[name], `Invalid limit ${name}`);
  }
  const ids = acceptance.map((item, i) => {
    requireThat(text(typeof item === 'string' ? item : item.description), 'Missing criterion');
    return item.id || `AC-${i + 1}`;
  });
  const coverage = cases.map(c => c.requirementId);
  requireThat(ids.length === new Set(ids).size && ids.every(id => text(id) && coverage.includes(id)) &&
    coverage.every(id => ids.includes(id)), 'Incomplete requirement coverage');
  return createTask({ stateDir, repoDir, title, goal, acceptance, readPaths, writePaths, roles: selectors,
    limits: frozen, identityDecision, hostPlan: { bridgeBin: resolveBridgeBin(bridgeBin),
      cases: normalizeCases(cases.map(({ requirementId, ...c }) => c)), coverage } });
}

export function initLedger(key, { limits }) {
  checked(budget.initBudget({ ...key, limits: { maxNormalAudits: limits.maxAuditRounds,
    maxTotalAudits: limits.maxTotalRounds, maxFixAttemptsPerRootCause: limits.maxFixAttemptsPerRootCause } }));
}

export function ledgers(key) {
  const { state, passGate } = checked(findings.getFindingsState(key));
  return { records: state, blockers: passGate.blockers, budget: checked(budget.getBudgetStatus(key)) };
}

// The preparation creates budget accounts lazily. A merge may precede the first repair.
export function reconcileMerge(key, { sourceRootId, targetRootId, reason }) {
  const ids = { sourceRootId, targetRootId };
  const { records } = ledgers(key);
  if (records.roots[sourceRootId].mergedInto !== targetRootId) {
    checked(findings.mergeRoots({ ...key, ...ids, reason }));
  }
  const merged = withTaskLock(key.stateDir, key.taskId, () => {
    const { state } = checked(readBudget(key.stateDir, key.taskId));
    if (state.mergedRoots[sourceRootId] === targetRootId) return true;
    for (const id of Object.values(ids)) ensureRoot(state, id, new Date().toISOString());
    saveRecordState(getBudgetFile(key.stateDir, key.taskId), state, isBudgetState);
    return false;
  });
  if (!merged) checked(budget.mergeRootAccounts({ ...key, ...ids }));
}

export function rootValidationCases(h, records, rootId) {
  const appended = h.history.filter(item => item.type === 'append' && followRoot(records, item.rootId) === rootId);
  return [...new Set([...(records.roots[rootId]?.caseIds ?? []), ...appended.flatMap(item => item.caseIds)])];
}

export function validateDecision(ctx, action) {
  const { records, task, h } = ctx;
  const { finding, reportId, itemId } = action;
  const { fields } = checked({ ...findings.validateFindingEvidence(finding), errorCode: 'INCOMPLETE_EVIDENCE' });
  const known = h.validation.cases.map(c => c.caseId);
  const reports = h.reports.filter(r => r.role === 'auditor' && r.snapshotId === h.snapshotId && r.valid);
  const refs = new Set([h.validation.evidenceId, fields.caseId, ...reports.map(r => r.requestId)]);
  requireThat(known.includes(fields.caseId) && fields.requirementIds.includes(h.plan.coverage[known.indexOf(fields.caseId)]) &&
    fields.requirementIds.every(id => task.acceptance.items.some(i => i.id === id)),
    'Unknown case or requirement');
  requireThat(Array.isArray(finding.evidence) && finding.evidence.length === fields.evidence.length &&
    fields.evidence.every(ref => refs.has(ref) || (text(ref?.external) && ref.snapshotId === h.snapshotId)),
    'Unknown or stale evidence');
  if (reportId || itemId) {
    requireThat(reports.find(r => r.requestId === reportId)?.items.some(i => i.id === itemId) &&
      fields.evidence.includes(reportId), 'Unknown report item');
  }
  const root = records.roots[finding.rootId || finding.duplicateOf];
  if (finding.rootId || finding.duplicateOf) requireThat(root?.rootId && !root.mergedInto, 'Inactive root');
  if (!root && finding.status !== 'duplicate') requireThat(text(finding.newRootReason), 'New root reason required');
  if (root?.status === 'confirmed') requireThat(finding.status !== 'pending', 'Confirmed root needs a disposition');
  if (finding.status === 'resolved') {
    const ids = root ? rootValidationCases(h, records, root.rootId) : [];
    requireThat(ids.includes(fields.caseId) &&
      ids.every(id => h.validation.cases.some(c => c.caseId === id && c.status === 'passed')), 'Missing resolution evidence');
  }
  const normalized = { ...finding, findingId: `decision-${h.revision}` };
  checked(applyRecordFinding(structuredClone(records), normalized, new Date().toISOString()));
  return normalized;
}

export function pendingItems(h) {
  return h.reports.flatMap(r => r.items.filter(item => !h.history.some(a =>
    a.type === 'decide' && a.reportId === r.requestId && a.itemId === item.id))
    .map(item => ({ reportId: r.requestId, ...item })));
}

export function checkSource(diff) {
  // Baseline export checks changed deliverables. Include authorized read dependencies too.
  const { repo, baseline, scope } = diff.task;
  const source = inspectGitRepo(repo.canonicalRoot);
  const paths = new Set([...source.trackedPaths, ...source.untrackedPaths, ...baseline.copiedFiles]);
  const checkedPaths = new Set(diff.changedFiles.map(c => c.path));
  for (const path of paths) {
    if (checkedPaths.has(path) || isCredentialPath(path) || path.startsWith('.worktrees/') ||
      !matchesScope(path, [...scope.readPaths, ...scope.writePaths])) continue;
    const current = readRegularFileWithDigest(join(repo.canonicalRoot, path), repo.canonicalRoot);
    const original = baseline.fileDigests[path];
    if ((current.exists && !original) || (original && (current.sha256 !== original.sha256 || current.exists !== original.exists))) {
      diff.conflicts.push({ path, reason: current.nonRegular
        ? 'source_dependency_not_isolated' : 'source_dependency_changed' });
      diff.safeToApply = false;
    }
  }
  return diff;
}

export function canExempt(diff, changes) {
  if (!diff.changedFiles.length) return false;
  if (/^(?:GIT binary patch|.*mode (?:100755|120000))/m.test(readFileSync(diff.patchPath, 'utf8'))) return false;
  if (changes === undefined) return true;
  const paths = new Set(diff.changedFiles.map(f => f.path));
  const allowed = new Set(['style', 'comment', 'formatting', 'spelling', 'documentation']);
  return Array.isArray(changes) && changes.length === paths.size && new Set(changes.map(c => c.path)).size === paths.size &&
    changes.every(c => paths.has(c.path) && allowed.has(c.kind) && text(c.reason));
}

export function validationPassed(ctx) {
  const { h, diff, key } = ctx;
  const pass = checkValidationPass(key);
  return pass.passed && pass.evidenceId === h.validation?.evidenceId &&
    pass.contractHash === h.validation?.contractHash && h.snapshotId === diff.snapshotId;
}

export function workerReplayBlocker({ h, diff }, previous) {
  const { started, params: { role, snapshotId } } = h.intent;
  if (started && !previous) return 'Missing Bridge record, refusing to resend';
  const resumedWrite = role === 'implementer' && previous?.sessionId &&
    ['sending', 'sent', 'waiting', 'collecting', 'report_ready', 'adopted', 'failed'].includes(previous.phase);
  return diff.safeToApply && (diff.snapshotId === snapshotId || resumedWrite)
    ? null : 'Unexpected replica or source change';
}

export function actions(ctx) {
  const { h, diff, budget: ledger, records, task } = ctx;
  if (h.phase === 'terminal') return [];
  if (h.intent) {
    if (ctx.proofMissing) return ['finish'];
    if (h.intent.type === 'append') {
      return diff.safeToApply && diff.snapshotId === h.snapshotId ? ['recover', 'finish'] : ['finish'];
    }
    if (h.intent.params) {
      const previous = ctx.persistence.read().requests[h.intent.params.requestId];
      if (workerReplayBlocker(ctx, previous)) return ['finish'];
    }
    return ['recover'];
  }
  if (h.phase === 'blocked' || ctx.proofMissing || !diff.safeToApply || diff.snapshotId !== h.snapshotId) return ['finish'];
  if (h.phase === 'freeze') return ['recover', 'finish'];
  if (h.phase === 'validation') return ['validate', 'finish'];
  const list = ['finish', 'decide'];
  const roots = Object.values(records.roots).filter(r => !r.mergedInto);
  if (roots.length > 1) list.push('merge');
  if (roots.some(r => r.status === 'confirmed')) list.push('append');
  if (pendingItems(h).length) return list;
  const { remaining, state } = ledger;
  const confirmed = roots.filter(r => r.status === 'confirmed');
  if (canExempt(diff) && validationPassed(ctx) && !h.reports.some(r => r.role === 'auditor')) list.push('exempt');
  if (!remaining.totalAudits) return list;
  if (remaining.designReviews && remaining.totalAudits >= 2) list.push('review');
  if (ledger.designReviewRequired || (!state.audits.designReview.used && !remaining.normalAudits)) return list;
  list.push('audit');
  if (!task.scope.writePaths.length || blockersPending(ctx)) return list;
  if (h.phase === 'baseline' && !roots.length && !h.reports.length) list.push('implement');
  if (confirmed.length && h.reports.some(r => r.valid && r.role === 'auditor' && r.snapshotId === h.snapshotId) &&
    confirmed.some(r => {
      const account = state.roots[r.rootId];
      return !account?.locked && !account?.alternate.used && (!account ||
        account.localAttempts < state.limits.maxFixAttemptsPerRootCause || state.audits.designReview.used);
    })) list.push('repair');
  return list;
}

function blockersPending(ctx) {
  return ctx.blockers.some(b => b.type === 'pending_validation') ||
    Object.values(ctx.budget.state.batches).some(b => b.status === 'pending_validation');
}

export function checkConflict(conflict) {
  if (!conflict) return;
  requireThat(['requirements', 'authorization', 'compatibility'].includes(conflict.kind) &&
    ['cause', 'impact', 'attempts', 'complexity', 'recommendation', 'reason'].every(k => text(conflict[k])) &&
    Array.isArray(conflict.options) && new Set(conflict.options).size >= 2 && conflict.options.every(text) &&
    /[\u4e00-\u9fff]/.test(conflict.impact), 'Require genuine conflict and Chinese decision brief');
}

export function outcome(ctx) {
  const { h, diff, key, blockers, budget: ledger } = ctx;
  const confirmedDefects = blockers.filter(b => b.type === 'confirmed_defect');
  const gaps = blockers.filter(b => b.type !== 'confirmed_defect');
  const pass = checkValidationPass(key);
  if (!pass.passed || pass.evidenceId !== h.validation?.evidenceId || h.snapshotId !== diff.snapshotId ||
    pass.contractHash !== h.validation?.contractHash) gaps.push('当前快照缺少完整验收通过证据');
  if (!diff.safeToApply) gaps.push('越界或源工作树并发修改');
  if (h.finish && !h.finish.validated) gaps.push('终验时未取得完整通过证据');
  if (!h.finish) gaps.push('宿主尚未完成验收');
  if (ctx.proofMissing) gaps.push('缺少原始报告或预算证据');
  if (h.failure || h.intent || h.batch || blockersPending(ctx)) gaps.push(h.failure || '存在未完成请求或验证');
  if (pendingItems(h).length) gaps.push('审计发现尚未裁决');
  const last = h.reports.findLast(report => report.kind !== 'design_review');
  const audited = last?.valid && last.role === 'auditor' &&
    last.snapshotId === diff.snapshotId && last.contractHash === pass.contractHash &&
    h.history.some(a => a.type === 'validation' && a.evidenceId === last.verification && a.verdict === 'PASSED') &&
    ledger.state.audits.requests[last.requestId]?.status === 'completed';
  if (!audited && !(h.exemption?.behaviorUnchanged === true && text(h.exemption.reason) &&
    h.exemption.snapshotId === diff.snapshotId && Array.isArray(h.exemption.changes) &&
    canExempt(diff, h.exemption.changes))) gaps.push('缺少当前快照审计或有效豁免');
  const conflict = h.finish?.conflict;
  const { status } = budget.deriveTerminalStatus({ confirmedDefects, verificationGaps: gaps, userConflict: conflict?.impact });
  return { status, confirmedDefects, gaps, conflict, userInterventions: conflict ? 1 : 0,
    message: { PASSED: '验收通过', UNRESOLVED: '仍有确认缺陷', INCOMPLETE: '验证证据不足', NEEDS_DECISION: '需要用户裁决' }[status] };
}
