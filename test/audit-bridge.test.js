import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BridgeProtocolError,
  collectTurnReport,
  createBridgeController,
  createCliTransport,
  createTaskBridgePersistence,
  parseStructuredReport,
  REPORT_END_MARKER,
  validateOutputPage,
} from '../scripts/audit-controller/bridge.mjs';
import { dispatchProvenance } from '../scripts/audit-controller/bridge-support.mjs';

function parseOptions(args) {
  const options = {};
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) {
      options[arg] = true;
    } else {
      options[arg] = next;
      i += 1;
    }
  }
  return options;
}

function makeReport({ requestId, snapshotId, role = 'auditor', summary = '完成检查', findings = [] }) {
  const body = JSON.stringify({
    schemaVersion: 1,
    kind: 'bridge_report',
    requestId,
    snapshotId,
    role,
    status: 'completed',
    summary,
    findings,
  });
  return `<<<AGENT_BRIDGE_REPORT_BEGIN>>>\n${body}\n${REPORT_END_MARKER}\n`;
}

function fakeSessionUuid(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function createFakeRuntime({
  startNow = 1000,
  cliVersion = '0.12.1',
  serverVersion = '0.12.1',
} = {}) {
  const runtime = {
    now: startNow,
    version: cliVersion,
    serverVersion,
    instanceId: 'inst-1',
    responseId: 0,
    calls: [],
    sessions: new Map(),
    outputs: new Map(),
    closed: [],
    handlers: {},
    observe: null,
    onCreate: null,
    autoAck: true,
    ackFactory: null,
    ackCounter: 0,
    sessionCounter: 0,
    ok(result) {
      this.responseId += 1;
      return { id: `resp-${this.responseId}`, ok: true, result };
    },
    err(code, message) {
      this.responseId += 1;
      return { id: `resp-${this.responseId}`, ok: false, error: { code, message } };
    },
    raw(value) {
      return {
        status: 0,
        stdout: typeof value === 'string' ? value : JSON.stringify(value),
        stderr: '',
      };
    },
    sessionState(session) {
      const value = this.sessions.get(session);
      if (!value) return null;
      return {
        session: value.session,
        worker: 'pi',
        model: value.model,
        owner: value.owner,
        cwd: value.cwd,
        phase: value.phase || 'idle',
        progress_revision: value.progress_revision ?? 0,
      };
    },
    setOutput(session, turn, text) {
      if (!this.outputs.has(session)) this.outputs.set(session, new Map());
      this.outputs.get(session).set(turn, text);
    },
    addSession(session, overrides = {}) {
      this.sessions.set(session, {
        session,
        worker: 'pi',
        model: 'astra-config-model',
        owner: 'other-owner',
        cwd: '/other',
        phase: 'idle',
        progress_revision: 0,
        ...overrides,
      });
    },
    async transport(args) {
      runtime.calls.push([...args]);
      const method = args[0];
      if (runtime.observe) {
        await runtime.observe(method, args, runtime);
      }
      const handler = runtime.handlers[method];
      if (handler) {
        const result = await handler({ args, runtime, options: parseOptions(args) });
        if (result !== undefined) {
          return result;
        }
      }
      const options = parseOptions(args);
      if (method === '--version') {
        return runtime.raw(`agent-bridge ${runtime.version}\n`);
      }
      if (method === 'server' && args[1] === 'status') {
        return runtime.raw(
          runtime.ok({
            type: 'server_info',
            value: {
              version: runtime.serverVersion,
              instance_id: runtime.instanceId,
              process_id: 42,
              started_at_ms: startNow,
              active_sessions: runtime.sessions.size,
            },
          })
        );
      }
      if (method === 'create') {
        const policyPath = options['--pi-policy'];
        if (!policyPath || !existsSync(policyPath)) {
          return runtime.raw(runtime.err('invalid_policy', 'policy file missing'));
        }
        const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
        runtime.sessionCounter += 1;
        const session = `sess-${runtime.sessionCounter}`;
        runtime.sessions.set(session, {
          session,
          worker: 'pi',
          model: options['--model'],
          owner: options['--owner'],
          cwd: options['--cwd'],
          phase: 'running',
          progress_revision: 0,
        });
        if (runtime.autoAck) {
          runtime.ackCounter += 1;
          const ack = runtime.ackFactory
            ? runtime.ackFactory(runtime, args, policy)
            : {
                version: 1,
                session: fakeSessionUuid(runtime.ackCounter),
                role: policy.role,
                root: policy.root,
              };
          writeFileSync(`${policyPath}.ready`, JSON.stringify(ack));
        }
        if (runtime.onCreate) {
          runtime.onCreate(session, options, runtime, policy);
        }
        return runtime.raw(runtime.ok({ type: 'session', value: runtime.sessionState(session) }));
      }
      if (method === 'send') {
        if (!runtime.sessions.has(options['--session'])) {
          return runtime.raw(runtime.err('session_not_found', 'session not found'));
        }
        runtime.sessions.get(options['--session']).prompt = options['--text'];
        return runtime.raw(
          runtime.ok({
            type: 'session',
            value: runtime.sessionState(options['--session']),
          })
        );
      }
      if (method === 'wait') {
        const session = options['--session'];
        if (!runtime.sessions.has(session)) {
          return runtime.raw(runtime.err('session_not_found', 'session not found'));
        }
        return runtime.raw(
          runtime.ok({
            type: 'wait',
            value: {
              session,
              condition: 'tui_idle',
              satisfied: true,
              timed_out: false,
              stalled: false,
              progress_revision: 1,
              phase: 'idle',
              wait_reason: 'completed',
            },
          })
        );
      }
      if (method === 'output') {
        const session = options['--session'];
        const turn = Number(options['--turn']);
        const offset = Number(options['--offset'] ?? 0);
        const limit = Number(options['--limit'] ?? 16384);
        const text = runtime.outputs.get(session)?.get(turn);
        if (text === undefined) {
          return runtime.raw(runtime.err('turn_not_found', `turn ${turn} not found`));
        }
        const chars = Array.from(text);
        const offsets = [0];
        for (const char of chars) {
          offsets.push(offsets[offsets.length - 1] + Buffer.byteLength(char, 'utf8'));
        }
        const totalBytes = offsets[offsets.length - 1];
        const startIndex = offsets.indexOf(offset);
        if (startIndex < 0) {
          return runtime.raw(runtime.err('offset_not_boundary', 'offset is not a UTF-8 boundary'));
        }
        let endIndex = startIndex;
        while (
          endIndex < chars.length &&
          offsets[endIndex + 1] - offset <= limit
        ) {
          endIndex += 1;
        }
        const pageText = chars.slice(startIndex, endIndex).join('');
        const nextOffset = offsets[endIndex];
        if (offset < totalBytes && endIndex === startIndex) {
          return runtime.raw(runtime.err('limit_too_small', 'limit is smaller than next character'));
        }
        return runtime.raw(
          runtime.ok({
            type: 'turn_output',
            value: {
              session,
              turn,
              available_turns: [turn],
              source: 'pi_turn_transcript',
              offset,
              next_offset: nextOffset,
              total_bytes: totalBytes,
              text: pageText,
              eof: nextOffset === totalBytes,
            },
          })
        );
      }
      if (method === 'show') {
        const state = runtime.sessionState(options['--session']);
        if (!state) {
          return runtime.raw(runtime.err('session_not_found', 'session not found'));
        }
        return runtime.raw(runtime.ok({ type: 'session', value: state }));
      }
      if (method === 'list') {
        const sessions = [...runtime.sessions.values()].map((value) =>
          runtime.sessionState(value.session)
        );
        return runtime.raw(runtime.ok({ type: 'sessions', value: { sessions } }));
      }
      if (method === 'close') {
        const session = options['--session'];
        if (!runtime.sessions.has(session)) {
          return runtime.raw(runtime.err('session_not_found', 'session not found'));
        }
        runtime.sessions.delete(session);
        runtime.closed.push(session);
        return runtime.raw(runtime.ok({ type: 'accepted', value: { accepted: true } }));
      }
      return runtime.raw(runtime.err('unknown_command', `unknown command ${method}`));
    },
  };
  return runtime;
}

function createMemoryPersistence({ policyDir = null } = {}) {
  let state = { version: 1, taskId: 'task-test-abc123', requests: {} };
  const persistence = {
    policyDir,
    events: [],
    beforeCommit: null,
    read() {
      this.events.push({ type: 'read', state: structuredClone(state) });
      return structuredClone(state);
    },
    update(mutator) {
      this.events.push({ type: 'update-before', state: structuredClone(state) });
      const draft = structuredClone(state);
      const result = mutator(draft);
      if (this.beforeCommit) {
        const error = this.beforeCommit({
          previous: structuredClone(state),
          next: structuredClone(draft),
          result,
        });
        if (error) {
          this.events.push({ type: 'update-fail', state: structuredClone(state) });
          throw error;
        }
      }
      state = draft;
      this.events.push({ type: 'update-after', state: structuredClone(state) });
      return result;
    },
    snapshot() {
      return structuredClone(state);
    },
  };
  return persistence;
}

function createScenario(t, {
  autoAck = true,
  limits = {},
  roles = null,
  runtimeOptions = {},
  policyDirFor = (sandbox) => join(sandbox, 'policies'),
} = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-bridge-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, 'replica');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'main.js'), 'export const value = 1;\n');
  const policyDir = policyDirFor(sandbox, root);
  const runtime = createFakeRuntime(runtimeOptions);
  runtime.autoAck = autoAck;
  const persistence = createMemoryPersistence({ policyDir });
  const controller = createBridgeController({
    transport: runtime.transport,
    persistence,
    config: {
      roles: roles ?? {
        auditor: { model: 'astra-config-model', reasoning: 'low' },
        implementer: { model: 'deepseek-config-model' },
      },
      limits: {
        absoluteLimitMs: 10_000,
        stallLimitMs: 1_000,
        waitSliceMs: 100,
        readyTimeoutMs: 100,
        readyPollMs: 10,
        pageLimit: 64,
        ...limits,
      },
      policyDir,
    },
    now: () => runtime.now,
    sleep: async (ms) => {
      runtime.now += ms;
    },
  });
  return { sandbox, root, policyDir, runtime, persistence, controller };
}

function baseParams(root, overrides = {}) {
  return {
    requestId: 'req-1',
    role: 'auditor',
    snapshotId: 'snap-1',
    cwd: root,
    prompt: '请按报告格式完成独立审计。',
    read: ['src/**'],
    write: [],
    turn: 1,
    ...overrides,
  };
}

function callsOf(runtime, method) {
  return runtime.calls.filter((args) => args[0] === method);
}

test('collectTurnReport joins multi-page Chinese UTF-8 pages and rejects malformed pages', async () => {
  const text = `${'头部编号\n'}中文报告：${'甲乙丙丁戊己庚辛壬癸'.repeat(12)}\n尾部结束\n`;
  const chars = Array.from(text);
  const offsets = [0];
  for (const char of chars) offsets.push(offsets[offsets.length - 1] + Buffer.byteLength(char, 'utf8'));
  const totalBytes = offsets[offsets.length - 1];
  const pageLimit = 17;
  const requestPage = async ({ sessionId, turn, offset, limit }) => {
    const start = offsets.indexOf(offset);
    let end = start;
    while (end < chars.length && offsets[end + 1] - offset <= limit) end += 1;
    const pageText = chars.slice(start, end).join('');
    return {
      session: sessionId,
      turn,
      available_turns: [turn],
      source: 'pi_turn_transcript',
      offset,
      next_offset: offsets[end],
      total_bytes: totalBytes,
      text: pageText,
      eof: offsets[end] === totalBytes,
    };
  };
  const collected = await collectTurnReport({
    sessionId: 'sess-cn',
    turn: 3,
    pageLimit,
    requestPage,
  });
  assert.equal(collected.text, text);
  assert.equal(collected.turn, 3);
  assert.equal(collected.totalBytes, Buffer.byteLength(text, 'utf8'));
  assert.ok(collected.pages > 1);

  const basePage = {
    session: 'sess-cn',
    turn: 3,
    available_turns: [3],
    source: 'pi_turn_transcript',
    offset: 0,
    next_offset: Buffer.byteLength('中', 'utf8'),
    total_bytes: Buffer.byteLength('中文', 'utf8'),
    text: '中',
    eof: false,
  };
  const rejectCode = async (page, code, ctx = {}) => {
    await assert.rejects(
      () =>
        collectTurnReport({
          sessionId: 'sess-cn',
          turn: 3,
          pageLimit: 64,
          requestPage: async () => page,
          ...ctx,
        }),
      (error) => error instanceof BridgeProtocolError && error.code === code
    );
  };
  await rejectCode({ ...basePage, session: 'other' }, 'output_session_mismatch');
  await rejectCode({ ...basePage, turn: 2, available_turns: [2] }, 'output_turn_mismatch');
  await rejectCode({ ...basePage, source: 'other_source' }, 'invalid_output_source');
  await rejectCode({ ...basePage, offset: 1 }, 'output_offset_mismatch');
  await rejectCode({ ...basePage, next_offset: -1 }, 'invalid_output_page');
  await rejectCode({ ...basePage, next_offset: 1 }, 'output_length_mismatch');
  await rejectCode({ ...basePage, text: '', next_offset: 0, eof: false }, 'empty_output_page');
  await rejectCode(
    {
      ...basePage,
      text: '中文',
      next_offset: Buffer.byteLength('中文', 'utf8'),
      total_bytes: Buffer.byteLength('中文', 'utf8'),
      eof: false,
    },
    'truncated_output_page'
  );
  await rejectCode(
    {
      ...basePage,
      text: '中文',
      next_offset: Buffer.byteLength('中文', 'utf8'),
      total_bytes: 0,
      eof: false,
    },
    'output_offset_out_of_range'
  );
  await rejectCode({ ...basePage, text: '', offset: 0, next_offset: 0, total_bytes: 0, eof: true }, 'empty_output_page');

  // Repeated pages after progress are rejected by expected offset validation.
  let calls = 0;
  await assert.rejects(
    () =>
      collectTurnReport({
        sessionId: 'sess-cn',
        turn: 3,
        pageLimit: 64,
        requestPage: async () => {
          calls += 1;
          return { ...basePage, offset: 0, next_offset: basePage.next_offset };
        },
      }),
    (error) => error instanceof BridgeProtocolError && error.code === 'output_offset_mismatch'
  );
  assert.equal(calls, 2);
});

test('structured report requires exact schema, request/snapshot binding and explicit end marker', () => {
  const text = makeReport({
    requestId: 'req-1',
    snapshotId: 'snap-1',
    findings: [{ id: 'F1', severity: 'high', summary: '缺陷摘要' }],
  });
  const parsed = parseStructuredReport(text, {
    requestId: 'req-1',
    snapshotId: 'snap-1',
    role: 'auditor',
  });
  assert.equal(parsed.requestId, 'req-1');
  assert.equal(parsed.findings.length, 1);

  const parseError = (input, overrides, code) => {
    assert.throws(
      () =>
        parseStructuredReport(input, {
          requestId: 'req-1',
          snapshotId: 'snap-1',
          role: 'auditor',
          ...overrides,
        }),
      (error) => error instanceof BridgeProtocolError && error.code === code
    );
  };
  parseError('', {}, 'empty_report');
  parseError(text.slice(0, -REPORT_END_MARKER.length - 1), {}, 'missing_end_marker');
  parseError(text.replace(REPORT_END_MARKER, `${REPORT_END_MARKER}\nextra`), {}, 'trailing_report_content');
  parseError(makeReport({ requestId: 'old-req', snapshotId: 'snap-1' }), {}, 'stale_report_request');
  parseError(makeReport({ requestId: 'req-1', snapshotId: 'old-snap' }), {}, 'stale_report_snapshot');
  parseError(makeReport({ requestId: 'req-1', snapshotId: 'snap-1', role: 'implementer' }), {}, 'report_role_mismatch');
  const begin = text.indexOf('{');
  const end = text.indexOf(REPORT_END_MARKER);
  parseError(
    `${text.slice(0, begin)}{ invalid json }${text.slice(end)}`,
    {},
    'invalid_report_json'
  );
  const obj = JSON.parse(text.slice(begin, end).trim());
  delete obj.findings;
  parseError(
    `<<<AGENT_BRIDGE_REPORT_BEGIN>>>\n${JSON.stringify(obj)}\n${REPORT_END_MARKER}`,
    {},
    'invalid_report_schema'
  );
});

test('a saved EOF checkpoint resumes without a worker query', async () => {
  const text = '完整报告';
  const totalBytes = Buffer.byteLength(text);
  let saved;
  await assert.rejects(collectTurnReport({
    sessionId: 'sess-1', turn: 1,
    requestPage: async () => ({
      session: 'sess-1', turn: 1, source: 'pi_turn_transcript', offset: 0,
      text, next_offset: totalBytes, total_bytes: totalBytes, eof: true,
    }),
    onPage: (checkpoint) => {
      saved = checkpoint;
      throw new Error('interrupted after checkpoint write');
    },
  }), /interrupted after checkpoint write/);
  assert.deepEqual(await collectTurnReport({
    sessionId: 'sess-1', turn: 1, initial: saved,
    requestPage: async () => assert.fail('worker must not be queried after EOF'),
  }), { sessionId: 'sess-1', turn: 1, source: 'pi_turn_transcript', text, totalBytes, pages: 1 });
});

test('close requires a positive acknowledgment and can be retried', async (t) => {
  const { root, runtime, controller } = createScenario(t);
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  const replies = [
    { type: 'session', value: {} },
    { type: 'accepted', value: { accepted: false } },
    { type: 'accepted', value: {} },
  ];
  runtime.handlers.close = () => runtime.raw(runtime.ok(replies.shift()));
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.adopted, true);
  assert.equal(result.closed, false);
  assert.equal((await controller.closeOwnedSession('req-1')).closed, false);
  assert.equal((await controller.closeOwnedSession('req-1')).closed, false);
  assert.equal(runtime.sessions.has('sess-1'), true);
  delete runtime.handlers.close;
  assert.equal((await controller.closeOwnedSession('req-1')).closed, true);
  assert.equal((await controller.closeOwnedSession('req-1')).alreadyClosed, true);
  assert.deepEqual(runtime.closed, ['sess-1']);
});

test('restricted Pi uses config model without prompt, validates ready ack, sends once, exact turn, and closes only owned session', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, controller, policyDir } = scenario;
  runtime.addSession('sess-other', { owner: 'other-owner', cwd: join(root, 'other') });
  const report = makeReport({ requestId: 'req-1', snapshotId: 'snap-1' });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, report);
  };
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.ok, true);
  assert.equal(result.status, 'adopted');
  assert.equal(result.adopted, true);
  assert.equal(result.reused, false);
  assert.equal(result.report.parsed.requestId, 'req-1');
  assert.equal(result.closed, true);
  assert.equal(result.model, 'astra-config-model:low');
  assert.equal(result.reasoning, 'low');

  const createCall = callsOf(runtime, 'create')[0];
  assert.deepEqual(createCall.slice(0, 3), ['create', '--worker', 'pi']);
  const createOpts = parseOptions(createCall);
  assert.equal(createOpts['--model'], 'astra-config-model:low');
  const provenance = dispatchProvenance(scenario.persistence.snapshot().requests['req-1']);
  assert.deepEqual(provenance.requested, { model: 'astra-config-model', reasoning: 'low' });
  assert.equal(provenance.cli.modelSelector, createOpts['--model']);
  assert.equal(provenance.cli.delivery, 'response_received');
  assert.deepEqual(provenance.effective, { model: null, reasoning: null, status: 'unverified' });
  assert.equal(provenance.runtimeSessionId, 'sess-1');
  assert.equal(provenance.permissionReceipt.role, 'auditor');
  assert.notEqual(provenance.permissionReceipt.sessionId, provenance.runtimeSessionId);
  assert.equal(createOpts['--cwd'], root);
  assert.match(createOpts['--owner'], /^bridge:policy-req-1-/);
  assert.ok(createOpts['--pi-policy'].startsWith(policyDir));
  if (process.platform !== 'win32') {
    assert.equal(statSync(policyDir).mode & 0o077, 0, 'policy directory is private before use');
  }
  assert.equal(Object.prototype.hasOwnProperty.call(createOpts, '--prompt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(createOpts, '--sandbox'), false);

  const policy = JSON.parse(readFileSync(createOpts['--pi-policy'], 'utf8'));
  assert.deepEqual(policy, {
    version: 1,
    role: 'auditor',
    root,
    read: ['src/**'],
    write: [],
  });
  const sendCalls = callsOf(runtime, 'send');
  assert.equal(sendCalls.length, 1);
  assert.deepEqual(sendCalls[0], ['send', '--session', 'sess-1', '--text', baseParams(root).prompt]);
  const outputCall = callsOf(runtime, 'output')[0];
  assert.equal(parseOptions(outputCall)['--turn'], '1');
  assert.ok(callsOf(runtime, 'create').length === 1);
  assert.deepEqual(runtime.closed, ['sess-1']);
  assert.ok(runtime.sessions.has('sess-other'));
});

test('invalid policy directory is rejected without modifying the replica', async (t) => {
  const { root, runtime, controller, persistence } = createScenario(t, {
    policyDirFor: (_sandbox, replica) => join(replica, 'controller', 'policies'),
  });
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.status, 'configuration_error');
  assert.equal(result.reason, 'policy_inside_replica');
  assert.equal(existsSync(join(root, 'controller')), false);
  assert.deepEqual((await persistence.read()).requests, {});
  assert.deepEqual(callsOf(runtime, 'create'), []);
});

test('role model is required from passed config and no fallback or dispatch occurs', async (t) => {
  const scenario = createScenario(t, {
    roles: { auditor: { model: 'only-auditor-model' } },
  });
  const { root, runtime, controller } = scenario;
  const missing = await controller.executeRequest(
    baseParams(root, { requestId: 'req-impl', role: 'implementer', prompt: '实现修复' })
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'configuration_error');
  assert.equal(missing.reason, 'missing_role_model');
  assert.equal(missing.dispatched, false);
  assert.equal(runtime.calls.length, 0);

  const auditorWrite = await controller.executeRequest(
    baseParams(root, { requestId: 'req-write', write: ['src/**'] })
  );
  assert.equal(auditorWrite.ok, false);
  assert.equal(auditorWrite.status, 'configuration_error');
  assert.equal(auditorWrite.reason, 'invalid_scope');
  assert.equal(runtime.calls.length, 0);
});

test('Pi model selector preserves internal colons, applies/rejects known reasoning suffix before dispatch', async (t) => {
  const appended = createScenario(t, {
    roles: { implementer: { model: 'provider/model:internal', reasoning: 'medium' } },
  });
  appended.runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(
      session,
      1,
      makeReport({ requestId: 'req-impl', snapshotId: 'snap-impl', role: 'implementer' })
    );
  };
  const appendedResult = await appended.controller.executeRequest(
    baseParams(appended.root, {
      requestId: 'req-impl',
      role: 'implementer',
      snapshotId: 'snap-impl',
      prompt: '实现修改',
      write: ['src/**'],
    })
  );
  assert.equal(appendedResult.ok, true);
  assert.equal(
    parseOptions(callsOf(appended.runtime, 'create')[0])['--model'],
    'provider/model:internal:medium'
  );
  assert.equal(appendedResult.model, 'provider/model:internal:medium');
  assert.equal(appendedResult.reasoning, 'medium');
  const appendedRecord = appended.persistence.snapshot().requests['req-impl'];
  assert.equal(appendedRecord.configuredModel, 'provider/model:internal');
  assert.equal(appendedRecord.model, 'provider/model:internal:medium');
  assert.equal(appendedRecord.reasoning, 'medium');

  const explicit = createScenario(t, {
    roles: { auditor: { model: 'provider/audit:high', reasoning: 'high' } },
  });
  explicit.runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  const explicitResult = await explicit.controller.executeRequest(baseParams(explicit.root));
  assert.equal(explicitResult.ok, true);
  assert.equal(
    parseOptions(callsOf(explicit.runtime, 'create')[0])['--model'],
    'provider/audit:high'
  );
  assert.equal(explicitResult.model, 'provider/audit:high');
  assert.equal(explicitResult.reasoning, 'high');

  const explicitOnly = createScenario(t, {
    roles: { auditor: { model: 'provider/audit:xhigh' } },
  });
  explicitOnly.runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  const explicitOnlyResult = await explicitOnly.controller.executeRequest(
    baseParams(explicitOnly.root)
  );
  assert.equal(explicitOnlyResult.ok, true);
  assert.equal(explicitOnlyResult.model, 'provider/audit:xhigh');
  assert.equal(explicitOnlyResult.reasoning, 'xhigh');

  for (const [roles, reason] of [
    [{ auditor: { model: 'provider/audit:high', reasoning: 'low' } }, 'reasoning_model_conflict'],
    [{ auditor: { model: 'provider/audit', reasoning: 'extreme' } }, 'invalid_role_reasoning'],
  ]) {
    const invalid = createScenario(t, { roles });
    const result = await invalid.controller.executeRequest(baseParams(invalid.root));
    assert.equal(result.ok, false);
    assert.equal(result.status, 'configuration_error');
    assert.equal(result.reason, reason);
    assert.equal(result.dispatched, false);
    assert.equal(invalid.runtime.calls.length, 0);
    assert.equal(Object.keys(invalid.persistence.snapshot().requests).length, 0);
  }
});

test('ready ack must be present, valid, session-bound and unique before send', async (t) => {
  // Missing ack times out without sending prompt.
  const missingScenario = createScenario(t, {
    autoAck: false,
    limits: { readyTimeoutMs: 30, readyPollMs: 5 },
  });
  const missing = await missingScenario.controller.executeRequest(
    baseParams(missingScenario.root)
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'ready_ack_timeout');
  assert.equal(callsOf(missingScenario.runtime, 'send').length, 0);
  assert.equal(callsOf(missingScenario.runtime, 'output').length, 0);
  assert.equal(callsOf(missingScenario.runtime, 'create').length, 1);

  // Wrong role ack is rejected before send.
  const wrongRoleScenario = createScenario(t);
  wrongRoleScenario.runtime.ackFactory = (_rt, _args, policy) => ({
    version: 1,
    session: fakeSessionUuid(99),
    role: policy.role === 'auditor' ? 'implementer' : 'auditor',
    root: policy.root,
  });
  const wrongRole = await wrongRoleScenario.controller.executeRequest(
    baseParams(wrongRoleScenario.root)
  );
  assert.equal(wrongRole.ok, false);
  assert.equal(wrongRole.reason, 'ready_ack_role_mismatch');
  assert.equal(callsOf(wrongRoleScenario.runtime, 'send').length, 0);

  // Non-UUID session is rejected before send.
  const invalidScenario = createScenario(t);
  invalidScenario.runtime.ackFactory = (_rt, _args, policy) => ({
    version: 1,
    session: 'not-a-uuid',
    role: policy.role,
    root: policy.root,
  });
  const invalid = await invalidScenario.controller.executeRequest(baseParams(invalidScenario.root));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid_ready_ack');
  assert.equal(callsOf(invalidScenario.runtime, 'send').length, 0);

  // Duplicate ack session across logical requests is rejected for the second.
  const duplicateScenario = createScenario(t);
  duplicateScenario.runtime.ackFactory = (_rt, _args, policy) => ({
    version: 1,
    session: fakeSessionUuid(777),
    role: policy.role,
    root: policy.root,
  });
  duplicateScenario.runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(
      session,
      1,
      makeReport({ requestId: 'req-a', snapshotId: 'snap-a' })
    );
  };
  const first = await duplicateScenario.controller.executeRequest(
    baseParams(duplicateScenario.root, {
      requestId: 'req-a',
      snapshotId: 'snap-a',
    })
  );
  assert.equal(first.ok, true);
  const beforeSecond = callsOf(duplicateScenario.runtime, 'send').length;
  duplicateScenario.runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(
      session,
      1,
      makeReport({ requestId: 'req-b', snapshotId: 'snap-b' })
    );
  };
  const second = await duplicateScenario.controller.executeRequest(
    baseParams(duplicateScenario.root, {
      requestId: 'req-b',
      snapshotId: 'snap-b',
    })
  );
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'duplicate_ready_session');
  assert.equal(callsOf(duplicateScenario.runtime, 'send').length, beforeSecond);
});

test('intent, session and request are persisted before create, send and fetch effects', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const report = makeReport({ requestId: 'req-persist', snapshotId: 'snap-persist' });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, report);
  };
  const observed = {};
  runtime.observe = (method, _args, _rt) => {
    if ((method === 'create' || method === 'send' || method === 'output') && !observed[method]) {
      observed[method] = persistence.snapshot().requests['req-persist'];
    }
  };
  const result = await controller.executeRequest(
    baseParams(root, {
      requestId: 'req-persist',
      snapshotId: 'snap-persist',
      prompt: '持久化检查',
    })
  );
  assert.equal(result.ok, true);
  assert.equal(observed.create.phase, 'creating');
  assert.equal(observed.create.prompt, '持久化检查');
  assert.equal(observed.create.model, 'astra-config-model:low');
  assert.equal(observed.create.configuredModel, 'astra-config-model');
  assert.equal(observed.create.reasoning, 'low');
  assert.equal(observed.create.snapshotId, 'snap-persist');
  assert.equal(observed.create.createAttempts, 1);
  assert.equal(observed.send.phase, 'sending');
  assert.equal(observed.send.sessionId, 'sess-1');
  assert.ok(observed.send.readyAck.session);
  assert.equal(observed.output.phase, 'collecting');
  assert.equal(observed.output.collection.turn, 1);
  assert.equal(observed.output.collection.offset, 0);
});

test('legacy unbound create fails closed and a known pending send is never redispatched', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const policyDir = join(scenario.sandbox, 'policies');
  mkdirSync(policyDir, { recursive: true });
  const policyPath = join(policyDir, 'policy-seeded.json');
  const policySpec = {
    version: 1,
    role: 'auditor',
    root,
    read: ['src/**'],
    write: [],
  };
  writeFileSync(policyPath, JSON.stringify(policySpec));
  writeFileSync(
    `${policyPath}.ready`,
    JSON.stringify({
      version: 1,
      session: fakeSessionUuid(501),
      role: 'auditor',
      root,
    })
  );
  const seed = {
    requestId: 'req-seed',
    role: 'auditor',
    snapshotId: 'snap-seed',
    model: 'astra-config-model:low',
    configuredModel: 'astra-config-model',
    reasoning: 'low',
    prompt: '恢复已有会话',
    cwd: root,
    owner: 'bridge:req-seed',
    turn: 1,
    policyPath,
    policySpec,
    phase: 'creating',
    sessionId: null,
    owned: false,
    readyAck: null,
    createAttempts: 1,
    recoveries: 0,
    waitBudget: null,
    collection: null,
    workerExited: false,
    reportRaw: null,
    reportMeta: null,
    report: null,
    adopted: false,
    adoptedAt: null,
    closed: false,
    closedAt: null,
    lastError: null,
    lastOutcome: null,
    createdAt: runtime.now,
    updatedAt: runtime.now,
  };
  await persistence.update((state) => {
    state.requests['req-seed'] = seed;
  });
  runtime.addSession('sess-existing', {
    owner: 'bridge:req-seed',
    model: 'astra-config-model:low',
    cwd: root,
  });
  runtime.setOutput(
    'sess-existing',
    1,
    makeReport({ requestId: 'req-seed', snapshotId: 'snap-seed' })
  );
  const params = baseParams(root, {
    requestId: 'req-seed',
    snapshotId: 'snap-seed',
    prompt: '恢复已有会话',
  });
  const recovered = await controller.executeRequest(params);
  assert.equal(recovered.reason, 'create_outcome_unknown');
  assert.equal(persistence.snapshot().requests['req-seed'].phase, 'creating');
  assert.equal(callsOf(runtime, 'create').length, 0);
  assert.equal(callsOf(runtime, 'list').length, 0);
  assert.equal(callsOf(runtime, 'send').length, 0);

  // Pending send from a crashed invocation is not resent.
  const pendingScenario = createScenario(t);
  const pendingRuntime = pendingScenario.runtime;
  const pendingPersistence = pendingScenario.persistence;
  const pendingRoot = pendingScenario.root;
  const pendingPolicyPath = join(pendingScenario.sandbox, 'policies', 'pending.json');
  mkdirSync(join(pendingScenario.sandbox, 'policies'), { recursive: true });
  const pendingPolicy = {
    version: 1,
    role: 'auditor',
    root: pendingRoot,
    read: ['src/**'],
    write: [],
  };
  writeFileSync(pendingPolicyPath, JSON.stringify(pendingPolicy));
  pendingRuntime.addSession('sess-pending', {
    owner: 'bridge:req-pending',
    model: 'astra-config-model:low',
    cwd: pendingRoot,
  });
  pendingRuntime.setOutput(
    'sess-pending',
    1,
    makeReport({ requestId: 'req-pending', snapshotId: 'snap-pending' })
  );
  await pendingPersistence.update((state) => {
    state.requests['req-pending'] = {
      ...seed,
      requestId: 'req-pending',
      snapshotId: 'snap-pending',
      prompt: '待发送请求',
      owner: 'bridge:req-pending',
      policyPath: pendingPolicyPath,
      policySpec: pendingPolicy,
      cwd: pendingRoot,
      phase: 'sending',
      sessionId: 'sess-pending',
      owned: true,
      readyAck: { version: 1, session: fakeSessionUuid(601), role: 'auditor', root: pendingRoot },
    };
  });
  const pendingResult = await pendingScenario.controller.executeRequest(
    baseParams(pendingRoot, {
      requestId: 'req-pending',
      snapshotId: 'snap-pending',
      prompt: '待发送请求',
    })
  );
  assert.equal(pendingResult.ok, true, JSON.stringify(pendingResult));
  assert.equal(callsOf(pendingRuntime, 'send').length, 0);
  assert.ok(callsOf(pendingRuntime, 'output').length >= 1);
});

test('lost create acknowledgement recovers an exact session even if Runtime rolled over before launch', async (t) => {
  const { root, runtime, persistence, controller } = createScenario(t);
  const params = baseParams(root);
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
    throw new Error('lost create acknowledgement');
  };
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  assert.equal(persistence.snapshot().requests['req-1'].createInstance, 'inst-1');
  assert.equal(dispatchProvenance(persistence.snapshot().requests['req-1']).cli.delivery, 'unconfirmed');
  assert.equal(runtime.sessions.size, 1);
  const session = runtime.sessions.get('sess-1');
  runtime.sessions.clear();
  runtime.instanceId = 'replacement';
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  assert.equal(callsOf(runtime, 'create').length, 1);
  // The status probe may precede a replacement Runtime that receives the original create.
  runtime.sessions.set(session.session, session);

  const recovered = await controller.executeRequest(params);
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(runtime.sessionCounter, 1);
  assert.equal(callsOf(runtime, 'create').length, 1);
  assert.equal(callsOf(runtime, 'list').length, 2);
  assert.equal(callsOf(runtime, 'send').length, 1);
  assert.equal(dispatchProvenance(persistence.snapshot().requests['req-1']).cli.delivery, 'unconfirmed');
});

test('a delayed create is never reissued and discovery refuses unrelated or ambiguous sessions', async (t) => {
  const { root, runtime, controller } = createScenario(t);
  const params = baseParams(root);
  let hidden;
  runtime.onCreate = (session, _options, rt) => {
    hidden = rt.sessions.get(session);
    rt.sessions.delete(session);
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
    throw new Error('lost create acknowledgement before the session is visible');
  };
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  assert.equal((await controller.closeOwnedSession('req-1')).reason, 'create_outcome_unknown');
  runtime.addSession('foreign', { owner: hidden.owner, model: 'wrong-model', cwd: root });
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  runtime.sessions.set(hidden.session, hidden);
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  assert.equal(callsOf(runtime, 'create').length, 1);
  assert.equal(callsOf(runtime, 'send').length, 0);
  assert.equal(callsOf(runtime, 'close').length, 0);
  runtime.sessions.delete('foreign');
  const recovered = await controller.executeRequest(params);
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(callsOf(runtime, 'create').length, 1);
  assert.equal(callsOf(runtime, 'send').length, 1);
  assert.deepEqual(runtime.closed, [hidden.session]);
});

test('same logical request ID in different tasks has independent owner and policy', async (t) => {
  const left = createScenario(t);
  const right = createScenario(t);
  const runtime = left.runtime;
  const other = createBridgeController({
    transport: runtime.transport,
    persistence: right.persistence,
    config: { roles: { auditor: { model: 'astra-config-model', reasoning: 'low' } } },
  });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  const first = await left.controller.executeRequest(baseParams(left.root));
  const second = await other.executeRequest(baseParams(right.root));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.notEqual(first.sessionId, second.sessionId);
  const [a, b] = callsOf(runtime, 'create').map(parseOptions);
  assert.notEqual(a['--owner'], b['--owner']);
  assert.notEqual(a['--pi-policy'], b['--pi-policy']);
});

test('an active request excludes resume and public close without blocking a different request', { timeout: 2500 }, async (t) => {
  const { root, runtime, persistence, controller } = createScenario(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  runtime.handlers.wait = async ({ options }) => {
    if (options['--session'] !== 'sess-1') return undefined;
    entered.resolve();
    await release.promise;
    return undefined;
  };
  runtime.onCreate = (session, _options, rt) => {
    const [requestId, snapshotId] = session === 'sess-1' ? ['req-1', 'snap-1'] : ['req-2', 'snap-2'];
    rt.setOutput(session, 1, makeReport({ requestId, snapshotId }));
  };
  const params = baseParams(root);
  const first = controller.executeRequest(params);
  await entered.promise;
  try {
    const busy = await controller.executeRequest(params);
    assert.equal(busy.reason, 'request_busy');
    assert.equal(busy.status, 'incomplete');
    assert.equal(busy.codeRejection, false);
    assert.deepEqual(await controller.closeOwnedSession('req-1'), {
      ok: false, closed: false, reason: 'request_busy',
    });
    assert.equal(persistence.snapshot().requests['req-1'].phase, 'waiting');
    assert.equal(callsOf(runtime, 'wait').length, 1);
    const other = await controller.executeRequest(baseParams(root, { requestId: 'req-2', snapshotId: 'snap-2' }));
    assert.equal(other.ok, true, JSON.stringify(other));
    assert.deepEqual(runtime.closed, ['sess-2']);
  } finally {
    release.resolve();
    await first;
  }
  assert.equal((await first).ok, true);
  assert.equal((await controller.executeRequest(params)).reused, true);
  assert.equal(callsOf(runtime, 'send').length, 2);
});

test('a dead driver is reclaimed after the lock grace and its same-generation request resumes', async (t) => {
  const { root, runtime, persistence, controller } = createScenario(t);
  const params = baseParams(root);
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
    throw new Error('lost create acknowledgement');
  };
  assert.equal((await controller.executeRequest(params)).reason, 'create_outcome_unknown');
  const lock = `${persistence.snapshot().requests['req-1'].policyPath}.driver.lock`;
  const store = new URL('../scripts/audit-controller/store.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { acquireLock } from ${JSON.stringify(store)}; acquireLock(process.argv[1]);`, lock],
  { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal((await controller.executeRequest(params)).reason, 'request_busy');
  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  const resumed = await controller.executeRequest(params);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(runtime.sessionCounter, 1);
  assert.equal(callsOf(runtime, 'send').length, 1);
  assert.equal(existsSync(lock), false);
});

test('worker exit before report is a communication failure with bounded recovery, not code rejection or no-benefit', async (t) => {
  const scenario = createScenario(t, {
    limits: { absoluteLimitMs: 5_000, stallLimitMs: 1_000, waitSliceMs: 100 },
  });
  const { root, runtime, persistence, controller } = scenario;
  runtime.handlers.wait = async ({ options, runtime: rt }) => {
    rt.now += Number(options['--timeout-ms']);
    return rt.raw(
      rt.ok({
        type: 'wait',
        value: {
          session: options['--session'],
          condition: 'tui_idle',
          satisfied: false,
          timed_out: false,
          stalled: false,
          progress_revision: 2,
          phase: 'exited',
          exit_code: 1,
          wait_reason: 'process_exited',
        },
      })
    );
  };
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.classification, 'communication_error');
  assert.equal(result.reason, 'worker_exit');
  assert.equal(result.codeRejection, false);
  assert.equal(result.noBenefit, false);
  assert.equal(callsOf(runtime, 'output').length, 3);
  const saved = persistence.snapshot().requests['req-1'];
  assert.equal(saved.adopted, false);
  assert.equal(saved.phase, 'failed');
  assert.equal(saved.recoveries, 2);

  const cached = await controller.executeRequest(baseParams(root));
  assert.equal(cached.ok, false);
  assert.equal(cached.reused, true);
  assert.equal(callsOf(runtime, 'output').length, 3);
});

test('runtime restart before fetch recovers once and bounded recovery stops after two retries', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const report = makeReport({ requestId: 'req-1', snapshotId: 'snap-1' });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, report);
  };
  let waitCalls = 0;
  runtime.handlers.wait = async ({ options, runtime: rt }) => {
    waitCalls += 1;
    if (waitCalls === 1) {
      rt.instanceId = 'inst-2';
      return rt.raw(
        rt.ok({
          type: 'wait',
          value: {
            session: options['--session'],
            condition: 'tui_idle',
            satisfied: false,
            timed_out: false,
            stalled: false,
            progress_revision: 1,
            runtime_restarted: true,
            wait_reason: 'runtime_restarted',
            phase: 'running',
          },
        })
      );
    }
    return rt.raw(
      rt.ok({
        type: 'wait',
        value: {
          session: options['--session'],
          condition: 'tui_idle',
          satisfied: true,
          timed_out: false,
          stalled: false,
          progress_revision: 2,
          phase: 'idle',
          wait_reason: 'completed',
        },
      })
    );
  };
  const recovered = await controller.executeRequest(baseParams(root));
  assert.equal(recovered.ok, true);
  assert.equal(waitCalls, 2);
  assert.equal(callsOf(runtime, 'send').length, 1);
  assert.equal(persistence.snapshot().requests['req-1'].recoveries, 1);

  // Fetch communication failure is also bounded to max 2 recoveries (3 attempts).
  const boundedScenario = createScenario(t);
  const boundedRuntime = boundedScenario.runtime;
  boundedRuntime.handlers.wait = async ({ options, runtime: rt }) => {
    return rt.raw(
      rt.ok({
        type: 'wait',
        value: {
          session: options['--session'],
          condition: 'tui_idle',
          satisfied: true,
          timed_out: false,
          stalled: false,
          progress_revision: 1,
          phase: 'idle',
          wait_reason: 'completed',
        },
      })
    );
  };
  boundedRuntime.handlers.output = async () => {
    throw new Error('socket reset during output');
  };
  const bounded = await boundedScenario.controller.executeRequest(baseParams(boundedScenario.root));
  assert.equal(bounded.ok, false);
  assert.equal(bounded.status, 'incomplete');
  assert.equal(bounded.classification, 'communication_error');
  assert.equal(bounded.reason, 'recovery_exhausted');
  assert.equal(bounded.codeRejection, false);
  assert.equal(bounded.noBenefit, false);
  assert.equal(callsOf(boundedRuntime, 'output').length, 3);
  assert.equal(
    boundedScenario.persistence.snapshot().requests['req-1'].recoveries,
    2
  );
});

test('runtime restart after fetch/adoption failure adopts persisted report exactly once without refetching', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const report = makeReport({
    requestId: 'req-once',
    snapshotId: 'snap-once',
    findings: [{ id: 'F1', severity: 'medium', summary: '检查项' }],
  });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, report);
  };
  let failedAdoption = false;
  persistence.beforeCommit = ({ previous, next }) => {
    const before = previous.requests['req-once'];
    const after = next.requests['req-once'];
    if (before && after && !before.adopted && after.adopted && !failedAdoption) {
      failedAdoption = true;
      const error = new Error('simulated crash before adoption commit');
      error.code = 'crash_before_adoption';
      return error;
    }
    return null;
  };
  const first = await controller.executeRequest(
    baseParams(root, {
      requestId: 'req-once',
      snapshotId: 'snap-once',
    })
  );
  assert.equal(first.ok, false);
  assert.equal(first.status, 'state_error');
  const afterFetch = persistence.snapshot().requests['req-once'];
  assert.equal(afterFetch.phase, 'report_ready');
  assert.equal(afterFetch.adopted, false);
  assert.equal(afterFetch.reportRaw, report);
  const outputCallsBefore = callsOf(runtime, 'output').length;
  assert.ok(outputCallsBefore >= 1);

  runtime.instanceId = 'inst-after-restart';
  runtime.sessions.clear(); // Simulate the old runtime session being gone after restart.
  const second = await controller.executeRequest(
    baseParams(root, {
      requestId: 'req-once',
      snapshotId: 'snap-once',
    })
  );
  assert.equal(second.ok, true);
  assert.equal(second.status, 'adopted');
  assert.equal(second.adopted, true);
  assert.equal(second.reused, false);
  assert.equal(second.report.raw, report);
  assert.equal(callsOf(runtime, 'output').length, outputCallsBefore);
  const adoptedState = persistence.snapshot().requests['req-once'];
  assert.equal(adoptedState.adopted, true);
  assert.equal(adoptedState.phase, 'adopted');

  const third = await controller.executeRequest(
    baseParams(root, {
      requestId: 'req-once',
      snapshotId: 'snap-once',
    })
  );
  assert.equal(third.ok, true);
  assert.equal(third.status, 'adopted');
  assert.equal(third.adopted, false);
  assert.equal(third.reused, true);
  assert.equal(callsOf(runtime, 'output').length, outputCallsBefore);
  assert.equal(persistence.snapshot().requests['req-once'].adoptedAt, adoptedState.adoptedAt);
});

test('malformed report in report_ready fails terminally, closes owned session, and retries cached', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const malformed = '<<<AGENT_BRIDGE_REPORT_BEGIN>>>\n{"not":"valid report"}\n';
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, malformed);
  };
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'invalid_report');
  assert.equal(result.classification, 'report_validation');
  assert.equal(result.reason, 'missing_end_marker');
  assert.equal(result.requestId, 'req-1');
  assert.equal(result.role, 'auditor');
  assert.equal(result.snapshotId, 'snap-1');
  assert.equal(result.sessionId, 'sess-1');
  assert.equal(result.closed, true);
  const saved = persistence.snapshot().requests['req-1'];
  assert.equal(saved.phase, 'failed');
  assert.equal(saved.adopted, false);
  assert.equal(saved.closed, true);
  assert.equal(saved.lastOutcome.reason, 'missing_end_marker');
  assert.deepEqual(runtime.closed, ['sess-1']);
  assert.equal(runtime.sessions.has('sess-1'), false);

  const outputCalls = callsOf(runtime, 'output').length;
  const cached = await controller.executeRequest(baseParams(root));
  assert.equal(cached.ok, false);
  assert.equal(cached.reused, true);
  assert.equal(cached.status, 'invalid_report');
  assert.equal(cached.reason, 'missing_end_marker');
  assert.equal(cached.requestId, 'req-1');
  assert.equal(cached.role, 'auditor');
  assert.equal(cached.snapshotId, 'snap-1');
  assert.equal(cached.sessionId, 'sess-1');
  assert.equal(cached.closed, true);
  assert.equal(callsOf(runtime, 'output').length, outputCalls);
  assert.equal(callsOf(runtime, 'create').length, 1);
});

test('prepared CAS miss retries and does not clobber concurrent report_ready state', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const report = makeReport({ requestId: 'req-1', snapshotId: 'snap-1', summary: '并发报告' });
  runtime.addSession('sess-concurrent', {
    owner: 'bridge:req-1',
    model: 'astra-config-model:low',
    cwd: root,
  });
  const originalUpdate = persistence.update.bind(persistence);
  let interleaved = false;
  persistence.update = (mutator) => {
    const snapshot = persistence.snapshot();
    if (!interleaved && snapshot.requests['req-1']) {
      interleaved = true;
      originalUpdate((state) => {
        const rec = state.requests['req-1'];
        runtime.sessions.get('sess-concurrent').owner = rec.owner;
        rec.phase = 'report_ready';
        rec.sessionId = 'sess-concurrent';
        rec.owned = true;
        rec.reportRaw = report;
        rec.reportMeta = {
          sessionId: 'sess-concurrent',
          turn: 1,
          source: 'pi_turn_transcript',
          totalBytes: Buffer.byteLength(report),
          pages: 1,
        };
        rec.updatedAt = runtime.now;
      });
    }
    return originalUpdate(mutator);
  };
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'adopted');
  assert.equal(result.adopted, true);
  assert.equal(result.report.raw, report);
  assert.equal(result.sessionId, 'sess-concurrent');
  assert.equal(result.closed, true);
  const saved = persistence.snapshot().requests['req-1'];
  assert.equal(saved.phase, 'adopted');
  assert.equal(saved.adopted, true);
  assert.equal(saved.lastOutcome, null);
  assert.deepEqual(runtime.closed, ['sess-concurrent']);
});

test('adoptReport CAS miss retries against latest report instead of reporting adopted and closing', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, persistence, controller } = scenario;
  const reportA = makeReport({ requestId: 'req-1', snapshotId: 'snap-1', summary: '旧报告' });
  const reportB = makeReport({ requestId: 'req-1', snapshotId: 'snap-1', summary: '新报告' });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, reportA);
  };
  const originalUpdate = persistence.update.bind(persistence);
  let interleaved = false;
  persistence.update = (mutator) => {
    const snapshot = persistence.snapshot();
    const rec = snapshot.requests['req-1'];
    if (
      !interleaved &&
      rec &&
      rec.phase === 'report_ready' &&
      !rec.adopted &&
      rec.reportRaw === reportA
    ) {
      interleaved = true;
      originalUpdate((state) => {
        state.requests['req-1'].reportRaw = reportB;
        state.requests['req-1'].updatedAt = runtime.now;
      });
    }
    return originalUpdate(mutator);
  };
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'adopted');
  assert.equal(result.adopted, true);
  assert.equal(result.reused, false);
  assert.ok(result.report);
  assert.equal(result.report.raw, reportB);
  assert.equal(result.report.parsed.summary, '新报告');
  assert.equal(result.closed, true);
  const saved = persistence.snapshot().requests['req-1'];
  assert.equal(saved.adopted, true);
  assert.equal(saved.phase, 'adopted');
  assert.equal(saved.report.raw, reportB);
  assert.deepEqual(runtime.closed, ['sess-1']);
});

test('cached terminal failure retry preserves request identity fields', async (t) => {
  // Early return after prepare sees the persisted terminal failure.
  const scenario = createScenario(t, {
    autoAck: false,
    limits: { readyTimeoutMs: 30, readyPollMs: 5 },
  });
  const { root, runtime, controller } = scenario;
  const first = await controller.executeRequest(baseParams(root));
  assert.equal(first.ok, false);
  assert.equal(first.status, 'incomplete');
  assert.equal(first.reason, 'ready_ack_timeout');
  assert.equal(first.requestId, 'req-1');
  assert.equal(first.role, 'auditor');
  assert.equal(first.snapshotId, 'snap-1');
  assert.equal(first.sessionId, 'sess-1');
  assert.equal(first.closed, true);
  const cached = await controller.executeRequest(baseParams(root));
  assert.equal(cached.ok, false);
  assert.equal(cached.reused, true);
  assert.equal(cached.status, first.status);
  assert.equal(cached.reason, first.reason);
  assert.equal(cached.requestId, 'req-1');
  assert.equal(cached.role, 'auditor');
  assert.equal(cached.snapshotId, 'snap-1');
  assert.equal(cached.sessionId, 'sess-1');
  assert.equal(cached.closed, true);
  assert.equal(callsOf(runtime, 'create').length, 1);

  // Early return inside the loop sees a concurrent terminal failure after prepare.
  const secondScenario = createScenario(t);
  const secondRuntime = secondScenario.runtime;
  const secondPersistence = secondScenario.persistence;
  const secondController = secondScenario.controller;
  secondRuntime.observe = (method, _args, rt) => {
    if (method === '--version') {
      secondPersistence.update((state) => {
        const rec = state.requests['req-1'];
        rec.phase = 'failed';
        rec.sessionId = 'sess-concurrent';
        rec.lastOutcome = {
          ok: false,
          status: 'incomplete',
          classification: 'communication_error',
          reason: 'concurrent_failure',
          codeRejection: false,
          noBenefit: false,
        };
        rec.updatedAt = rt.now;
      });
    }
  };
  const second = await secondController.executeRequest(baseParams(secondScenario.root));
  assert.equal(second.ok, false);
  assert.equal(second.reused, true);
  assert.equal(second.reason, 'concurrent_failure');
  assert.equal(second.requestId, 'req-1');
  assert.equal(second.role, 'auditor');
  assert.equal(second.snapshotId, 'snap-1');
  assert.equal(second.sessionId, 'sess-concurrent');
  assert.equal(second.closed, false);
  assert.equal(callsOf(secondRuntime, 'create').length, 0);

  // Cached close failure reason is retained across retries.
  const closeScenario = createScenario(t, {
    autoAck: false,
    limits: { readyTimeoutMs: 30, readyPollMs: 5 },
  });
  closeScenario.runtime.handlers.show = async ({ options, runtime: rt }) => {
    const state = rt.sessionState(options['--session']);
    return rt.raw(rt.ok({ type: 'session', value: { ...state, owner: 'different-owner' } }));
  };
  const closeFirst = await closeScenario.controller.executeRequest(baseParams(closeScenario.root));
  assert.equal(closeFirst.ok, false);
  assert.equal(closeFirst.closeReason, 'owner_mismatch');
  assert.equal(closeFirst.closed, false);
  const closeCached = await closeScenario.controller.executeRequest(baseParams(closeScenario.root));
  assert.equal(closeCached.reused, true);
  assert.equal(closeCached.requestId, 'req-1');
  assert.equal(closeCached.sessionId, 'sess-1');
  assert.equal(closeCached.closeReason, 'owner_mismatch');
  assert.equal(closeCached.closed, false);
});

test('stall uses real progress_revision, ignores terminal redraws, and absolute limit still bounds progress', async (t) => {
  // Terminal redraw: same progress_revision never resets stall timer.
  const stallScenario = createScenario(t, {
    limits: {
      absoluteLimitMs: 500,
      stallLimitMs: 100,
      waitSliceMs: 30,
    },
  });
  const stallRuntime = stallScenario.runtime;
  stallRuntime.handlers.wait = async ({ options, runtime: rt }) => {
    rt.now += Number(options['--timeout-ms']);
    return rt.raw(
      rt.ok({
        type: 'wait',
        value: {
          session: options['--session'],
          condition: 'tui_idle',
          satisfied: false,
          timed_out: true,
          stalled: false,
          progress_revision: 7,
          since_last_progress_ms: rt.now - 1000,
          phase: 'running',
          wait_reason: 'wall_timeout',
        },
      })
    );
  };
  const stalled = await stallScenario.controller.executeRequest(baseParams(stallScenario.root));
  assert.equal(stalled.ok, false);
  assert.equal(stalled.status, 'incomplete');
  assert.equal(stalled.reason, 'stalled');
  assert.equal(stalled.classification, 'communication_error');
  assert.equal(stalled.codeRejection, false);
  assert.equal(stalled.noBenefit, false);
  assert.equal(callsOf(stallRuntime, 'wait').length, 4);
  assert.equal(stallRuntime.now, 1100); // 100ms stall window from clock 1000.

  // Real progress resets stall timer and can complete past stallLimit.
  const progressScenario = createScenario(t, {
    limits: {
      absoluteLimitMs: 500,
      stallLimitMs: 100,
      waitSliceMs: 30,
    },
  });
  const progressRuntime = progressScenario.runtime;
  let progressCalls = 0;
  progressRuntime.handlers.wait = async ({ options, runtime: rt }) => {
    progressCalls += 1;
    rt.now += Number(options['--timeout-ms']);
    return rt.raw(
      rt.ok({
        type: 'wait',
        value: {
          session: options['--session'],
          condition: 'tui_idle',
          satisfied: progressCalls === 5,
          timed_out: progressCalls !== 5,
          stalled: false,
          progress_revision: progressCalls,
          phase: progressCalls === 5 ? 'idle' : 'running',
          wait_reason: progressCalls === 5 ? 'completed' : 'wall_timeout',
        },
      })
    );
  };
  progressRuntime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  const progressed = await progressScenario.controller.executeRequest(
    baseParams(progressScenario.root)
  );
  assert.equal(progressed.ok, true);
  assert.equal(progressCalls, 5);
  assert.ok(progressRuntime.now > 1000 + 100);

  // Progress at the end of a full stall-length poll grants a fresh window.
  const late = createScenario(t, { limits: { absoluteLimitMs: 500, stallLimitMs: 100, waitSliceMs: 100 } });
  let latePolls = 0;
  late.runtime.handlers.wait = ({ options, runtime: rt }) => {
    latePolls += 1;
    rt.now += Number(options['--timeout-ms']);
    return rt.raw(rt.ok({ type: 'wait', value: {
      session: options['--session'],
      satisfied: latePolls === 2,
      progress_revision: 1,
      since_last_progress_ms: latePolls === 1 ? 0 : 100,
      phase: latePolls === 2 ? 'idle' : 'running',
    } }));
  };
  late.runtime.onCreate = progressRuntime.onCreate;
  assert.equal((await late.controller.executeRequest(baseParams(late.root))).ok, true);
  assert.equal(latePolls, 2);

  // Absolute limit stops even when progress_revision keeps advancing.
  const absoluteScenario = createScenario(t, {
    limits: {
      absoluteLimitMs: 100,
      stallLimitMs: 1_000,
      waitSliceMs: 30,
    },
  });
  const absoluteRuntime = absoluteScenario.runtime;
  let absoluteRevision = 0;
  absoluteRuntime.handlers.wait = async ({ options, runtime: rt }) => {
    rt.now += Number(options['--timeout-ms']);
    absoluteRevision += 1;
    return rt.raw(
      rt.ok({
        type: 'wait',
        value: {
          session: options['--session'],
          condition: 'tui_idle',
          satisfied: false,
          timed_out: true,
          stalled: false,
          progress_revision: absoluteRevision,
          phase: 'running',
          wait_reason: 'wall_timeout',
        },
      })
    );
  };
  const absolute = await absoluteScenario.controller.executeRequest(
    baseParams(absoluteScenario.root)
  );
  assert.equal(absolute.ok, false);
  assert.equal(absolute.reason, 'absolute_timeout');
  assert.equal(absolute.classification, 'communication_error');
  assert.equal(absoluteRuntime.now, 1100);
  assert.equal(callsOf(absoluteRuntime, 'wait').length, 4);
});

test('closing only owned sessions refuses owner mismatch and unknown requests', async (t) => {
  const scenario = createScenario(t);
  const { root, runtime, controller } = scenario;
  runtime.addSession('sess-other', { owner: 'someone-else', cwd: root });
  const report = makeReport({ requestId: 'req-1', snapshotId: 'snap-1' });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, report);
  };
  const mismatch = createScenario(t);
  const mismatchRuntime = mismatch.runtime;
  mismatchRuntime.addSession('sess-other', { owner: 'someone-else', cwd: mismatch.root });
  mismatchRuntime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  mismatchRuntime.handlers.show = async ({ options, runtime: rt }) => {
    const state = rt.sessionState(options['--session']);
    return rt.raw(
      rt.ok({
        type: 'session',
        value: { ...state, owner: 'different-owner' },
      })
    );
  };
  const result = await mismatch.controller.executeRequest(baseParams(mismatch.root));
  assert.equal(result.ok, true);
  assert.equal(result.closed, false);
  assert.equal(result.closeReason, 'owner_mismatch');
  assert.deepEqual(mismatchRuntime.closed, []);
  assert.ok(mismatchRuntime.sessions.has('sess-1'));
  assert.ok(mismatchRuntime.sessions.has('sess-other'));

  const closedAgain = await mismatch.controller.closeOwnedSession('req-1');
  assert.equal(closedAgain.closed, false);
  assert.equal(closedAgain.reason, 'owner_mismatch');
  const missingRequest = await mismatch.controller.closeOwnedSession('unknown-req');
  assert.equal(missingRequest.ok, true);
  assert.equal(missingRequest.closed, false);
  assert.equal(missingRequest.reason, 'request_not_found');
});

test('Runtime CLI/server version mismatch blocks dispatch before any create or send', async (t) => {
  const scenario = createScenario(t, {
    runtimeOptions: { cliVersion: '0.12.0', serverVersion: '0.12.1' },
  });
  const { root, runtime, controller } = scenario;
  const result = await controller.executeRequest(baseParams(root));
  assert.equal(result.ok, false);
  assert.equal(result.status, 'runtime_incompatible');
  assert.equal(result.reason, 'runtime_version_mismatch');
  assert.equal(result.dispatched, false);
  assert.deepEqual(
    runtime.calls.map((args) => args[0]),
    ['--version', 'server']
  );
  assert.equal(callsOf(runtime, 'create').length, 0);
  assert.equal(callsOf(runtime, 'send').length, 0);
});

test('default task persistence uses a separate bridge-state file and fails closed on corruption', async (t) => {
  const scenario = createScenario(t);
  const { sandbox, root, runtime } = scenario;
  const stateDir = join(sandbox, 'state');
  const taskId = 'task-abc-1234abcd';
  const taskDir = join(stateDir, 'tasks', taskId);
  mkdirSync(taskDir, { recursive: true });
  const intentPath = join(taskDir, 'intent.json');
  const intentBody = JSON.stringify({ action: 'export-diff', sentinel: 'keep-me' });
  writeFileSync(intentPath, intentBody);
  const adapter = createTaskBridgePersistence({ stateDir, taskId });
  assert.equal(adapter.stateFile, join(taskDir, 'bridge-state.json'));
  assert.equal(adapter.stateFile === intentPath, false);
  const controller = createBridgeController({
    transport: runtime.transport,
    persistence: adapter,
    config: {
      roles: { auditor: { model: 'astra-config-model' } },
      limits: { readyTimeoutMs: 100, readyPollMs: 10, pageLimit: 64 },
    },
    now: () => runtime.now,
    sleep: async (ms) => {
      runtime.now += ms;
    },
  });
  runtime.onCreate = (session, _options, rt) => {
    rt.setOutput(session, 1, makeReport({ requestId: 'req-1', snapshotId: 'snap-1' }));
  };
  const saved = await controller.executeRequest(baseParams(root));
  assert.equal(saved.ok, true);
  assert.equal(readFileSync(intentPath, 'utf8'), intentBody);
  assert.ok(existsSync(adapter.stateFile));
  const persisted = JSON.parse(readFileSync(adapter.stateFile, 'utf8'));
  assert.equal(persisted.version, 1);
  assert.equal(persisted.requests['req-1'].adopted, true);

  // Corrupted state is never treated as an empty/fresh task.
  writeFileSync(adapter.stateFile, '{"version":1,"taskId":', 'utf8');
  const corruptRuntime = createFakeRuntime();
  const corruptController = createBridgeController({
    transport: corruptRuntime.transport,
    persistence: adapter,
    config: { roles: { auditor: { model: 'astra-config-model' } } },
    now: () => corruptRuntime.now,
  });
  const corrupted = await corruptController.executeRequest(baseParams(root, { requestId: 'req-new' }));
  assert.equal(corrupted.ok, false);
  assert.equal(corrupted.status, 'state_error');
  assert.equal(corrupted.reason, 'corrupted_state');
  assert.equal(corruptRuntime.calls.length, 0);
});

test('production CLI transport spawns argument arrays with shell disabled', async () => {
  const captured = [];
  const spawnImpl = (bin, args, options) => {
    captured.push({ bin, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.from('{"ok":true}\n'));
      child.stderr.emit('data', Buffer.from(''));
      child.emit('close', 0, null);
    });
    return child;
  };
  const transport = createCliTransport({
    bin: 'C:/runtime/agent-bridge.exe',
    spawnImpl,
    env: { TEST_ENV: '1' },
  });
  const result = await transport.run([
    'create',
    '--worker',
    'pi',
    '--cwd',
    'C:/path with spaces/replica',
    '--pi-policy',
    'C:/state/policy.json',
  ]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '{"ok":true}\n');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].bin, 'C:/runtime/agent-bridge.exe');
  assert.deepEqual(captured[0].args, [
    'create',
    '--worker',
    'pi',
    '--cwd',
    'C:/path with spaces/replica',
    '--pi-policy',
    'C:/state/policy.json',
  ]);
  assert.equal(captured[0].options.shell, false);
  assert.equal(captured[0].options.windowsHide, true);
  assert.deepEqual(captured[0].options.stdio, ['ignore', 'pipe', 'pipe']);
});

test('live bridge smoke requires opt-in and a configured auditor before creating evidence or Runtime', t => {
  const root = mkdtempSync(join(tmpdir(), 'bridge-smoke-optin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const models = join(root, 'models.json');
  const output = join(root, 'evidence');
  writeFileSync(models, '{}');
  const script = fileURLToPath(new URL('../scripts/audit-controller-smoke.mjs', import.meta.url));
  const args = [process.execPath, models, output];
  const missingOptIn = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(missingOptIn.status, 0);
  assert.match(missingOptIn.stderr, /Explicit opt-in required/);
  assert.equal(existsSync(output), false);
  const missingModel = spawnSync(process.execPath, [script, '--run-live', ...args], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(missingModel.status, 0);
  assert.match(missingModel.stderr, /Configured auditor model required/);
  assert.equal(existsSync(output), false);
});
