import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { hostCommand } from '../scripts/audit-controller.mjs';
import { createManaged } from '../scripts/audit-controller/host-gates.mjs';
import { listTasks } from '../scripts/audit-controller/tasks.mjs';

const program = expression => `import { writeFileSync } from 'node:fs';
const result = (${expression}) ? 'yes' : 'no';
writeFileSync('effect', result); console.log(result);\n`;
const good = program('process.argv[2] === "valid"');
const bad = program('true');
const config = {
  goal: 'accept only valid input', acceptance: ['preserve valid', 'reject invalid'],
  readPaths: ['app.mjs', 'view.css'], writePaths: ['app.mjs', 'view.css'],
  roles: { implementer: { model: 'local/write', reasoning: 'high' }, auditor: { model: 'local/read:low' } },
  cases: ['valid', 'invalid'].map((id, i) => ({ id, requirementId: `AC-${i + 1}`, entry: 'app.mjs',
    description: id, args: [id], expect: { stdout: i ? 'no\n' : 'yes\n', files: { effect: i ? 'no' : 'yes' } } })),
};
function temporary(t) {
  const dir = mkdtempSync(resolve('host-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
const json = path => JSON.parse(readFileSync(path, 'utf8'));
function fixture(t, initial = bad) {
  const base = temporary(t), repoDir = join(base, 'src'), stateDir = join(base, 'state');
  mkdirSync(repoDir);
  execFileSync('git', ['init', '-q'], { cwd: repoDir });
  writeFileSync(join(repoDir, 'app.mjs'), initial);
  writeFileSync(join(repoDir, 'view.css'), 'body {color:red}\n');
  const calls = [], sessions = new Map(), prompts = [], commands = [];
  const ctx = { repoDir, stateDir, calls, prompts, commands, edit() {}, findings: [] };
  function transport(args) {
    const [cmd] = args, arg = name => args[args.indexOf('--' + name) + 1];
    const reply = (type, value) => JSON.stringify({ id: 'cli', ok: true, result: { type, value } });
    commands.push(cmd);
    if (cmd === '--version') return 'agent-bridge 0.12.1';
    if (cmd === 'server') return reply('server_info', { version: ctx.serverVersion ?? '0.12.1', instance_id: 'host-fixture-runtime' });
    if (cmd === 'create') {
      const policy = json(arg('pi-policy')), session = randomUUID();
      const { role, root } = policy, active = ctx.config ?? config, roleConfig = active.roles?.[role] ?? {};
      assert.equal(arg('worker'), 'pi');
      assert.deepEqual(policy.write, role === 'auditor' ? [] : active.writePaths);
      const reasoning = roleConfig.reasoning && !roleConfig.model.endsWith(`:${roleConfig.reasoning}`) ? `:${roleConfig.reasoning}` : '';
      assert.equal(arg('model'), ctx.expectedModel ?? `${roleConfig.model}${reasoning}`);
      writeFileSync(arg('pi-policy') + '.ready', JSON.stringify({ version: 1, session, role, root }));
      const s = { session, worker: 'pi', model: arg('model'), owner: arg('owner'), role, root, cwd: root };
      sessions.set(session, s);
      if (ctx.dropCreateOnce) {
        ctx.dropCreateOnce = false;
        throw Error('fixture: lost create response');
      }
      return reply('session', s);
    }
    if (cmd === 'list') return reply('sessions', { sessions: [...sessions.values()] });
    const session = arg('session'), s = sessions.get(session);
    if (cmd === 'send') {
      const p = JSON.parse(arg('text'));
      calls.push(p.kind); prompts.push(p);
      ctx.onSend?.(p);
      if (s.role === 'implementer') ctx.edit(s.root);
      const report = { schemaVersion: 1, kind: 'bridge_report', role: s.role, requestId: p.requestId,
        snapshotId: p.snapshotId, status: 'completed', summary: s.role === 'implementer' ? 'private rationale' : 'PASS',
        findings: s.role === 'implementer' ? [] : ctx.findings };
      s.text = `<<<AGENT_BRIDGE_REPORT_BEGIN>>>\n${JSON.stringify(report)}\n<<<AGENT_BRIDGE_REPORT_END>>>`;
      return reply('accepted', { accepted: true });
    }
    if (cmd === 'wait') return reply('wait', { session, satisfied: true });
    if (cmd === 'output') {
      const n = Buffer.byteLength(s.text);
      return reply('turn_output', { session, turn: 1, source: 'pi_turn_transcript', text: s.text,
        offset: 0, next_offset: n, total_bytes: n, eof: true });
    }
    if (cmd === 'show') return reply('session', s);
    if (cmd === 'close') {
      if (ctx.pendingCloses > 0) { ctx.pendingCloses--; throw Error('fixture: close reply missing'); }
      sessions.delete(session);
      return reply('accepted', { accepted: true });
    }
    throw Error(cmd);
  }
  ctx.raw = opts => hostCommand({ stateDir, repoDir, taskId: ctx.view?.taskId, ...opts }, transport);
  ctx.run = async (command, extra = {}) => {
    const result = await ctx.raw({ command, ...extra });
    assert.equal(result.ok, true, JSON.stringify(result));
    ctx.view = result;
    return result;
  };
  ctx.start = () => ctx.run('create', { config: { ...(ctx.config ?? config), bridgeBin: join(base, 'controlled-cli') } });
  ctx.step = (type, extra = {}) => ctx.run('continue', { action: { type, phase: ctx.view.phase,
    snapshotId: ctx.view.snapshotId, revision: ctx.view.revision, ...extra } });
  ctx.finish = () => ctx.step('finish', { reason: '核对全部需求与副作用' });
  ctx.change = code => { ctx.edit = root => writeFileSync(join(root, 'app.mjs'), code); };
  return ctx;
}
const defect = { title: 'rejects valid', caseId: 'valid', requirementId: 'AC-1', expected: 'accept',
  trigger: 'valid input', actual: 'rejected', impact: 'blocks valid', status: 'confirmed',
  reason: 'observed output', evidence: ['valid'], newRootReason: 'first occurrence' };

test('frozen paired cases catch reject-all, repair requires current independent audit', async t => {
  const f = fixture(t);
  const start = await f.start();
  assert.deepEqual(start.validation.cases.map(c => c.status), ['passed', 'failed']);
  f.change(program('false'));
  const impl = await f.step('implement');
  assert.deepEqual(impl.validation.cases.map(c => c.status), ['failed', 'passed']);
  await assert.rejects(f.step('audit', { snapshotId: start.snapshotId }));
  await f.step('audit');
  assert.equal(f.prompts[1].verification.cases[0].status, 'failed');
  assert.equal(JSON.stringify(f.prompts[1]).includes('private rationale'), false);
  await assert.rejects(f.step('decide', { finding: { ...defect, evidence: ['unknown'] } }));
  await f.step('decide', { finding: defect });
  f.change(good);
  await f.step('repair', { rootIds: ['root-1'] });
  const account = json(f.view.evidenceRefs.budget).roots['root-1'];
  assert.equal(account.gains[0]?.type, 'fixed_confirmed_error');
  assert.equal(account.consecutiveNoGain, 0);
  await f.run('show');
  await f.step('audit');
  await f.step('decide', { finding: { ...defect, rootId: 'root-1', actual: 'accepted', status: 'resolved' } });
  assert.equal((await f.finish()).status, 'PASSED');
  assert.equal((await f.run('report')).userInterventions, 0);
  assert.deepEqual(f.calls, ['implement', 'normal', 'repair', 'normal']);
  assert.equal(readFileSync(join(f.repoDir, 'app.mjs'), 'utf8'), bad);
  const file = join(f.view.evidenceRefs.replicaDir, 'app.mjs');
  assert.equal(readFileSync(file, 'utf8'), good);
  const raw = readFileSync(f.view.evidenceRefs.reports);
  rmSync(f.view.evidenceRefs.reports);
  assert.equal((await f.run('report')).status, 'INCOMPLETE');
  writeFileSync(f.view.evidenceRefs.reports, raw);
  writeFileSync(file, bad);
  assert.equal((await f.run('report')).status, 'INCOMPLETE');
});

test('local and reviewer PASS cannot override failed cases, uncovered criteria or missing roles', async t => {
  const f = fixture(t);
  await assert.rejects(f.run('create', { config: { ...config, roles: {} } }));
  await assert.rejects(f.run('create', { config: { ...config, cases: config.cases.slice(1) } }));
  await f.start();
  f.change(program('false'));
  await f.step('implement');
  await f.step('audit');
  assert.equal((await f.finish()).status, 'INCOMPLETE');
  assert.deepEqual(f.calls, ['implement', 'normal']);
});

test('managed roles require explicit provider/model selectors without hardcoded vendor rejection', t => {
  const base = temporary(t), repoDir = join(base, 'repo'), stateDir = join(base, 'state');
  mkdirSync(repoDir);
  execFileSync('git', ['init', '-q'], { cwd: repoDir });
  writeFileSync(join(repoDir, 'app.mjs'), good);
  const make = (implementer, auditor = 'local/read') => createManaged({ stateDir, repoDir, config: {
    goal: 'model selector check', acceptance: ['case'], readPaths: ['app.mjs'], writePaths: ['app.mjs'],
    roles: { implementer: { model: implementer }, auditor: { model: auditor } },
    cases: [{ id: 'case', requirementId: 'AC-1', entry: 'app.mjs', args: [], expect: { stdout: 'yes\n' } }],
  } });
  assert.throws(() => make('unqualified'), /provider\/model/);
  assert.throws(() => make('deepseek'), /provider\/model/);
  assert.equal(make('provider/team/model-name', 'provider/team/auditor:low').ok, true);
});

test('host create accepts neutral nested provider/model selector and rejects short alias', async t => {
  const f = fixture(t, good);
  f.config = { ...config, roles: {
    implementer: { model: 'provider/team/model-name' }, auditor: { model: 'provider/team/auditor:low' },
  } };
  const start = await f.start();
  assert.equal(start.phase, 'baseline');
  assert.equal(start.validation.verdict, 'PASSED');
  const task = json(join(f.stateDir, 'tasks', start.taskId, 'task.json'));
  assert.equal(task.roles.implementer.model, 'provider/team/model-name');
  assert.equal(task.roles.auditor.model, 'provider/team/auditor:low');
  const alias = fixture(t, good);
  await assert.rejects(alias.run('create', { config: { ...config,
    roles: { implementer: { model: 'shortalias' }, auditor: { model: 'provider/team/auditor' } },
    bridgeBin: join(alias.stateDir, 'controlled-cli') } }), /provider\/model/);
});

test('exemption allows judged code comments but still requires validation and rejects mixed changes', async t => {
  const comment = fixture(t, good);
  comment.edit = root => {
    writeFileSync(join(root, 'app.mjs'), good + '// documentation only\n');
    writeFileSync(join(root, 'view.css'), 'body {color:blue}\n');
  };
  await comment.start();
  await comment.step('implement');
  await comment.step('exempt', { behaviorUnchanged: true, reason: '仅新增注释，完整差异不改变行为',
    changes: [{ path: 'app.mjs', kind: 'comment', reason: '仅增加说明注释' },
      { path: 'view.css', kind: 'style', reason: '颜色调整，无交互变化' }] });
  assert.equal((await comment.finish()).status, 'PASSED');

  const failed = fixture(t);
  failed.edit = root => writeFileSync(join(root, 'view.css'), 'body {display:none}\n');
  await failed.start();
  await failed.step('implement');
  assert.equal(failed.view.validation.verdict, 'FAILED');
  await assert.rejects(failed.step('exempt', { behaviorUnchanged: true, reason: '只改样式' }));
});

test('changed wording over overlapping active scope blocks silently resetting budgets', async t => {
  const f = fixture(t, good);
  const first = await f.start();
  const again = await f.start();
  assert.equal(again.taskId, first.taskId);
  const changed = { ...config, goal: 'changed task wording', bridgeBin: join(f.stateDir, 'controlled-cli') };
  const blocked = await f.raw({ command: 'create', config: changed });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errorCode, 'AMBIGUOUS_ACTIVE_TASK');
  assert.equal(blocked.taskId, first.taskId);
  const separate = await f.raw({ command: 'create',
    config: { ...changed, identityDecision: { reason: '新的独立验收目标，需单独预算' } } });
  assert.equal(separate.ok, true);
  assert.notEqual(separate.taskId, first.taskId);
  const task = json(join(f.stateDir, 'tasks', separate.taskId, 'task.json'));
  assert.equal(task.identityDecision.reason, '新的独立验收目标，需单独预算');
  assert.equal(task.identityDecision.priorTaskId, first.taskId);
});

test('only an explicit non-behavioral judgment can exempt a pure style change', async t => {
  const f = fixture(t, good);
  const css = root => writeFileSync(join(root, 'view.css'), 'body {color:blue}\n');
  f.edit = css;
  await f.start();
  await f.step('implement');
  await assert.rejects(f.step('exempt', { reason: 'css' }));
  const judgment = { behaviorUnchanged: true, reason: '仅修改颜色，交互不变',
    changes: [{ path: 'view.css', kind: 'style', reason: '仅调整颜色' }] };
  await f.step('exempt', judgment);
  assert.equal((await f.finish()).status, 'PASSED');
  assert.deepEqual(f.calls, ['implement']);
  const mixed = fixture(t);
  mixed.edit = root => { css(root); writeFileSync(join(root, 'app.mjs'), good); };
  await mixed.start();
  await mixed.step('implement');
  await assert.rejects(mixed.step('exempt', judgment));
  await assert.rejects(mixed.step('exempt', { ...judgment, changes: [...judgment.changes,
    { path: 'app.mjs', kind: 'behavior', reason: '改变输入校验' }] }));
  assert.equal((await mixed.finish()).status, 'INCOMPLETE');
});

test('concurrent edit blocks delivery, explicit authorization conflict outranks defects and gaps', async t => {
  const f = fixture(t);
  await f.start(); f.change(good);
  await f.step('implement'); await f.step('audit');
  await f.step('decide', { finding: defect });
  writeFileSync(join(f.repoDir, 'app.mjs'), 'user');
  await assert.rejects(f.step('finish', { reason: 'limit', conflict: { kind: 'budget' } }));
  const result = await f.step('finish', { reason: '授权冲突', conflict: { kind: 'authorization',
    cause: '同时修改同一文件', impact: '合并可能覆盖用户工作', attempts: '已保留两份', complexity: '无补偿分支',
    options: ['按用户版本重做', '保留补丁待合并'], recommendation: '保留两份', reason: '避免数据丢失' } });
  assert.equal(result.status, 'NEEDS_DECISION');
  assert.equal(result.userInterventions, 1);
  assert.equal(result.confirmedDefects.length, 1);
  assert.equal(result.conflicts.length, 1);
  assert.equal(readFileSync(join(f.repoDir, 'app.mjs'), 'utf8'), 'user');
  assert.equal(readFileSync(join(result.evidenceRefs.replicaDir, 'app.mjs'), 'utf8'), good);
});

const failing = { ...defect, title: 'accepts invalid', caseId: 'invalid', requirementId: 'AC-2',
  trigger: 'invalid', expected: 'reject', actual: 'accepted' , evidence: ['invalid'] };

test('restart reuses Bridge adoption and merge intent, no sixth audit or third local patch', async t => {
  const f = fixture(t);
  const { evidenceRefs: refs } = await f.start();
  let reserved;
  f.onSend = () => { reserved = json(refs.host); };
  await f.step('audit');
  writeFileSync(refs.host, JSON.stringify(reserved));
  await f.run('show');
  await f.step('recover');
  assert.equal(f.view.remaining.totalAudits, 4);
  await f.step('decide', { finding: failing });
  await f.step('decide', { finding: { ...failing, historyChecked: true, title: 'alias', newRootReason: 'separate input path' } });
  f.change(bad + '// first\n');
  await f.step('repair', { rootIds: ['root-1', 'root-2'] });
  writeFileSync(refs.host, JSON.stringify(reserved));
  await f.run('show');
  await f.step('recover');
  assert.equal(json(refs.budget).roots['root-1'].localAttempts, 1);
  const beforeMerge = json(refs.budget);
  await f.step('merge', { sourceRootId: 'root-2', targetRootId: 'root-1', reason: 'same branch' });
  const intent = json(refs.host + '.bak');
  assert.equal(intent.intent.type, 'merge');
  writeFileSync(refs.host, JSON.stringify(intent));
  writeFileSync(refs.budget, JSON.stringify(beforeMerge));
  await f.run('show');
  assert.equal(json(refs.budget).mergedRoots['root-2'], 'root-1');
  assert.equal(json(refs.budget).roots['root-1'].localAttempts, 1);
  await f.step('audit');
  f.change(bad + '// second\n');
  await f.step('repair', { rootIds: ['root-1'] });
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  assert.equal(f.view.allowedActions.includes('audit'), false);
  await assert.rejects(f.step('audit'));
  assert.equal((await f.run('show')).activeRequestId, undefined);
  await f.step('review', { reason: 'reassess acceptance rule' });
  assert.equal(f.prompts.at(-1).objective, 'reassess acceptance rule');
  await assert.rejects(f.step('review', { reason: 'again' }));
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  f.change(bad + '// alternative\n');
  await f.step('repair', { rootIds: ['root-1'], alternateEvidence: { oldAssumption: 'default accept',
    replacement: 'parse', deletedLogic: 'fallback', validation: 'paired inputs' } });
  await f.step('audit');
  await f.step('audit', { reason: 'confirm current path' });
  await assert.rejects(f.step('audit'));
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  assert.equal((await f.finish()).status, 'UNRESOLVED');
  assert.equal(f.view.userInterventions, 0);
  assert.equal(json(refs.budget).roots['root-1'].locked, true);
  assert.deepEqual(f.calls, ['normal', 'repair', 'normal', 'repair', 'design_review', 'repair', 'normal', 'final']);
});

test('recovery accepts the same frozen file expectations but rejects a changed contract', async t => {
  const f = fixture(t, good);
  const { evidenceRefs: refs } = await f.start();
  const frozen = json(refs.host);
  const interrupted = { ...frozen, phase: 'freeze' };
  const changed = structuredClone(interrupted);
  changed.plan.cases[0].expect.files.effect = 'different expected effect';
  writeFileSync(refs.host, JSON.stringify(changed));
  await f.run('show');
  await assert.rejects(f.step('recover'), /Frozen cases differ/);
  writeFileSync(refs.host, JSON.stringify(interrupted));
  await f.run('show');
  const recovered = await f.step('recover');
  assert.equal(recovered.validation.contractHash, frozen.contractHash);
  assert.equal(recovered.validation.verdict, 'PASSED');
  assert.deepEqual(f.calls, []);
});

test('host recovers a lost create response without another create or audit reservation', async t => {
  const f = fixture(t, good);
  const { evidenceRefs: refs } = await f.start();
  f.dropCreateOnce = true;
  const waiting = await f.step('audit');
  assert.equal(waiting.failure, 'create_outcome_unknown');
  assert.ok(waiting.activeRequestId);
  assert.deepEqual(waiting.allowedActions, ['recover']);
  assert.deepEqual(waiting.reports, []);
  assert.deepEqual(f.calls, []);
  const report = (await f.step('recover')).reports[0];
  assert.equal(report.requestId, waiting.activeRequestId);
  assert.equal(report.valid, true);
  assert.equal(report.closed, true);
  assert.equal(f.view.activeRequestId, undefined);
  assert.equal(f.view.failure ?? null, null);
  assert.deepEqual(f.calls, ['normal']);
  for (const command of ['create', 'send', 'close']) {
    assert.equal(f.commands.filter(x => x === command).length, 1);
  }
  const ledger = json(refs.budget);
  assert.equal(ledger.audits.usedTotal, 1);
  assert.equal(ledger.audits.requests[report.requestId].recoveryAttempts, 1);
  assert.equal((await f.finish()).status, 'PASSED');
});

test('per-dispatch selection is bound before creation and a pending writer is never started again', async t => {
  const f = fixture(t);
  const { evidenceRefs: refs } = await f.start();
  const worker = { model: 'local/alternate:low', reasoning: 'high' };
  await assert.rejects(f.step('implement', { selection: worker }), /reasoning_model_conflict/);
  assert.deepEqual(f.commands, []);
  assert.equal((await f.run('show')).activeRequestId, undefined);

  f.expectedModel = 'local/alternate:high';
  f.change(good);
  f.pendingCloses = 5;
  const waiting = await f.step('implement', { selection: { model: 'local/alternate', reasoning: 'high' } });
  assert.equal(waiting.failure, 'owned_close_pending');
  assert.deepEqual(waiting.allowedActions, ['recover']);
  await assert.rejects(f.step('recover', { selection: { model: 'local/other' } }), /fresh dispatch/);
  f.pendingCloses = 0;
  const recovered = await f.step('recover');
  assert.equal(recovered.validation.verdict, 'PASSED');
  assert.equal(recovered.reports[0].requestId, waiting.activeRequestId);
  assert.equal(recovered.reports[0].reportStatus, 'completed');
  assert.deepEqual(recovered.reports[0].launch.requested, { model: 'local/alternate', reasoning: 'high' });
  assert.equal(recovered.reports[0].launch.cli.modelSelector, f.expectedModel);
  assert.equal(recovered.reports[0].launch.effective.status, 'unverified');
  assert.equal(recovered.reports[0].launch.permissionReceipt.role, 'implementer');
  assert.equal(f.commands.filter(cmd => cmd === 'create').length, 1);
  assert.equal(f.commands.filter(cmd => cmd === 'send').length, 1);
  assert.equal(json(refs.host).intent, null);
  assert.equal((await f.run('report')).status, 'INCOMPLETE');
});

test('source changes let a pending audit finish incomplete without retrying the worker', async t => {
  const f = fixture(t, good);
  await f.start();
  f.dropCreateOnce = true;
  const waiting = await f.step('audit');
  assert.ok(waiting.activeRequestId);
  assert.deepEqual(waiting.allowedActions, ['recover']);
  const sent = [...f.commands];
  writeFileSync(join(f.repoDir, 'app.mjs'), good + '// concurrent edit\n');
  const changed = await f.run('show');
  assert.deepEqual(changed.allowedActions, ['finish']);
  await assert.rejects(f.step('recover'), /Action unavailable/);
  const finished = await f.finish();
  assert.equal(finished.status, 'INCOMPLETE');
  assert.equal(finished.activeRequestId, waiting.activeRequestId);
  assert.equal((await f.run('report')).status, 'INCOMPLETE');
  assert.deepEqual(f.commands, sent);
  assert.deepEqual(f.calls, []);
});

test('design review neither replaces an acceptance audit nor invalidates a verified audit', async t => {
  for (const audited of [true, false]) {
    const f = fixture(t, good);
    await f.start();
    if (audited) await f.step('audit');
    const review = await f.step('review', { reason: 'reassess the fixture design' });
    assert.equal(review.reports.at(-1).kind, 'design_review');
    assert.equal(review.reports.at(-1).valid, true);
    assert.equal((await f.finish()).status, audited ? 'PASSED' : 'INCOMPLETE');
  }
});

test('missing authorized target entry is observed failure and allows initial implementation', async t => {
  const f = fixture(t, good);
  f.config = { ...config, readPaths: ['app.mjs', 'view.css', 'missing.mjs'],
    writePaths: ['app.mjs', 'view.css', 'missing.mjs'],
    cases: [{ ...config.cases[0], entry: 'missing.mjs' }, config.cases[1]] };
  const start = await f.start();
  assert.equal(start.validation.verdict, 'FAILED');
  assert.equal(start.validation.cases[0].reason, 'entry_missing');
  assert.ok(start.allowedActions.includes('implement'));
  assert.equal((await f.finish()).status, 'INCOMPLETE');
});

test('pending validation blocks repair and resumes without sending a second patch', async t => {
  const f = fixture(t);
  const { evidenceRefs: refs } = await f.start();
  await f.step('audit'); await f.step('decide', { finding: failing });
  f.change(`setTimeout(() => {}, 12000);\n`);
  await f.step('repair', { rootIds: ['root-1'] });
  assert.equal(f.view.phase, 'validation');
  await f.run('show');
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  assert.equal(json(refs.budget).roots['root-1'].localAttempts, 0);
  assert.equal(Object.values(json(refs.findings).batches)[0].interrupted, true);
  assert.deepEqual(f.calls, ['normal', 'repair']);
});

test('audit items require decisions, append replays before repair and source dependency drift blocks pass', async t => {
  const f = fixture(t);
  await f.start();
  f.findings = [{ id: 'F1', severity: 'high', summary: 'invalid accepted' }];
  const audit = await f.step('audit');
  const reportId = audit.reports[0].requestId;
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  await assert.rejects(f.step('decide', { reportId, itemId: 'F1', finding: { ...failing, actual: '' } }));
  await assert.rejects(f.step('decide', { reportId, itemId: 'F1', finding: failing }));
  await f.step('decide', { reportId, itemId: 'F1', finding: { ...failing, evidence: [reportId] } });
  assert.equal(f.view.pendingItems.length, 0);
  const extra = { ...config.cases[1], id: 'missing', args: [] };
  const hostPath = f.view.evidenceRefs.host;
  const beforeAppend = json(hostPath);
  await f.step('append', { rootId: 'root-1', cases: [extra] });
  const appendedContractHash = f.view.validation.contractHash;
  writeFileSync(hostPath, JSON.stringify({
    ...beforeAppend, intent: { type: 'append', rootId: 'root-1', cases: [extra] },
  }));
  await f.run('show');
  await f.step('recover');
  assert.equal(f.view.validation.contractHash, appendedContractHash);
  assert.equal(f.view.validation.denominator, 3);
  assert.equal(f.view.validation.cases[2].status, 'failed');
  await f.step('decide', { finding: { ...failing, title: 'another observation of invalid acceptance',
    historyChecked: true, newRootReason: 'independently reported symptom' } });
  await f.step('merge', { sourceRootId: 'root-1', targetRootId: 'root-2', reason: 'same behavior' });
  assert.ok(f.view.roots.find(r => r.rootId === 'root-2').caseIds.includes(extra.id));
  f.findings = [];
  f.change(program('process.argv[2] === "valid" || process.argv.length === 2'));
  await f.step('repair', { rootIds: ['root-2'] });
  assert.deepEqual(f.view.validation.cases.map(c => c.status), ['passed', 'passed', 'failed']);
  const resolveRoot = () => f.step('decide', { finding: { ...failing, rootId: 'root-2', actual: 'rejected', status: 'resolved' } });
  await assert.rejects(resolveRoot(), /Missing resolution evidence/);
  await f.step('audit');
  f.change(good);
  await f.step('repair', { rootIds: ['root-2'] });
  assert.equal(f.view.validation.verdict, 'PASSED');
  await f.step('audit');
  await resolveRoot();
  writeFileSync(join(f.repoDir, 'view.css'), 'concurrent');
  const result = await f.finish();
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.conflicts[0].path, 'view.css');
});

test('snapshot drift blocks recovery of an interrupted append without losing its journal', async t => {
  const f = fixture(t);
  const { evidenceRefs: refs } = await f.start();
  await f.step('audit'); await f.step('decide', { finding: failing });
  const extra = { ...config.cases[1], id: 'missing', args: [] }, before = json(refs.host);
  await f.step('append', { rootId: 'root-1', cases: [extra] });
  const intent = { type: 'append', rootId: 'root-1', cases: [extra] };
  writeFileSync(refs.host, JSON.stringify({ ...before, intent }));
  writeFileSync(join(refs.replicaDir, 'view.css'), 'body {color:blue}\n');
  assert.deepEqual((await f.run('show')).allowedActions, ['finish']);
  await assert.rejects(f.step('recover'), /Action unavailable/);
  const result = await f.finish();
  assert.equal(result.status, 'UNRESOLVED');
  assert.ok(result.gaps.includes('存在未完成请求或验证'));
  assert.deepEqual(json(refs.host).intent, intent);
  assert.equal(json(refs.host).finish.validated, false);
  assert.deepEqual(f.calls, ['normal']);
});
test('3+1+1 reserves re-audit before repair and never dispatches a sixth review', async t => {
  const f = fixture(t);
  await f.start();
  await f.step('audit');
  await f.step('decide', { finding: failing });
  await f.step('audit'); await f.step('audit');
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  await f.step('review', { reason: 'reconsider parsing' });
  f.change(good);
  await f.step('repair', { rootIds: ['root-1'] });
  await f.step('audit', { reason: 'verify acceptance path' });
  await assert.rejects(f.step('repair', { rootIds: ['root-1'] }));
  await assert.rejects(f.step('audit'));
  assert.equal((await f.finish()).status, 'UNRESOLVED');
  assert.deepEqual(f.calls, ['normal', 'normal', 'normal', 'design_review', 'repair', 'final']);
});

test('explicit native CLI wins over env, installed binary wins over PATH', async t => {
  const { resolveBridgeBin } = await import('../scripts/audit-controller/host-gates.mjs');
  const home = temporary(t);
  const name = process.platform === 'win32' ? 'agent-bridge.exe' : 'agent-bridge';
  const native = join(home, '.agent-bridge', 'bin', name);
  assert.equal(resolveBridgeBin(undefined, {}, home), name);
  mkdirSync(dirname(native), { recursive: true });
  writeFileSync(native, 'offline path fixture');
  assert.equal(resolveBridgeBin(undefined, {}, home), native);
  const env = { AGENT_BRIDGE_BIN: join(home, 'env', name) };
  assert.equal(resolveBridgeBin(undefined, env, home), env.AGENT_BRIDGE_BIN);
  const explicit = join(home, 'custom cli', name);
  assert.equal(resolveBridgeBin(explicit, env, home), explicit);
});

test('incompatible server names both versions and never starts, closes or restarts anything', async t => {
  const f = fixture(t);
  const bridgeBin = join(f.stateDir, 'controlled', 'agent-bridge.exe');
  await f.run('create', { config: { ...config, bridgeBin } });
  f.serverVersion = '0.11.0';
  await f.step('audit');
  const result = await f.run('report');
  assert.equal(result.failure, 'runtime_version_mismatch');
  assert.equal(result.reports[0].bridgeBin, bridgeBin);
  assert.equal(result.reports[0].failureDetail.cliVersion, '0.12.1');
  assert.equal(result.reports[0].failureDetail.serverVersion, '0.11.0');
  assert.equal(result.status, 'INCOMPLETE');
  assert.deepEqual(f.commands, ['--version', 'server']);
});

test('packed local install runs managed create and report offline outside source tree', t => {
  const f = fixture(t, good), dir = temporary(t);
  const npm = process.env.npm_execpath || (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null);
  const run = (...args) => execFileSync(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), ...args, '--offline', '--ignore-scripts', '--no-audit',
    '--no-fund', '--cache', join(dir, 'cache')], { cwd: dir, encoding: 'utf8' });
  const [{ filename }] = JSON.parse(run('pack', process.cwd(), '--json'));
  run('install', '--prefix', dir, '--omit=optional', join(dir, filename));
  const pkg = join(dir, 'node_modules/@asural/agent-bridge');
  const shim = join(dir, 'node_modules/.bin/agent-bridge-audit' + (process.platform === 'win32' ? '.cmd' : ''));
  assert.ok(readFileSync(shim).length);
  const entry = join(pkg, json(join(pkg, 'package.json')).bin['agent-bridge-audit']);
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [entry, ...args, '--state-dir', f.stateDir], { cwd: dir }));
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify(config));
  const bridgeBin = join(dir, 'missing native', 'agent-bridge.exe');
  const start = cli('create', '--repo', f.repoDir, '--config', path, '--bridge-bin', bridgeBin, '--full');
  assert.equal(start.bridgeBin, bridgeBin);
  assert.equal(start.validation.verdict, 'PASSED');
  const { phase, revision, snapshotId } = start;
  const action = join(dir, 'action.json');
  writeFileSync(action, JSON.stringify({ phase, revision, snapshotId, type: 'audit' }));
  const blocked = cli('continue', '--task-id', start.taskId, '--action', action, '--full');
  assert.equal(blocked.failure, 'spawn_failed');
  assert.equal(blocked.reports[0].sessionId, null);
  assert.equal(cli('report', '--task-id', start.taskId).status, 'INCOMPLETE');
});

test('finished managed tasks leave active budget matching without releasing active overlaps', async t => {
  const f = fixture(t, good);
  const first = await f.start();
  const changed = { ...config, goal: 'another task over the same files', bridgeBin: join(f.stateDir, 'controlled-cli') };
  const createChanged = () => f.raw({ command: 'create', config: changed });
  assert.equal((await createChanged()).errorCode, 'AMBIGUOUS_ACTIVE_TASK');

  const finished = await f.finish();
  assert.equal(finished.phase, 'terminal');
  assert.equal(finished.status, 'INCOMPLETE');
  const listed = listTasks({ stateDir: f.stateDir }).tasks.find(task => task.taskId === first.taskId);
  assert.equal(listed.phase, finished.phase);
  assert.equal(listed.currentSnapshotId, finished.snapshotId);
  const second = await createChanged();
  assert.equal(second.ok, true);
  assert.notEqual(second.taskId, first.taskId);
  assert.equal((await createChanged()).taskId, second.taskId);

  f.view = second;
  await f.finish();
  const fresh = await f.start();
  assert.notEqual(fresh.taskId, first.taskId);
  assert.equal((await f.start()).taskId, fresh.taskId);
});


test('an in-scope nonregular dependency stays blocked without claiming it changed', async t => {
  const f = fixture(t, good);
  symlinkSync('view.css', join(f.repoDir, 'view-link.css'));
  execFileSync('git', ['add', 'view-link.css'], { cwd: f.repoDir });
  const result = await f.raw({ command: 'create', config: {
    ...config, readPaths: [...config.readPaths, 'view-link.css'],
  } });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.conflicts, [
    { path: 'view-link.css', reason: 'source_dependency_not_isolated' },
  ]);
});
