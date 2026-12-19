const { appendFileSync, readFileSync } = require('node:fs');
const { createInterface } = require('node:readline');

exports.run = function run({ trace, modeFile, model }) {
  const sessionId = 'kimi-fixture-' + process.pid;
  const mode = (() => {
    try { return readFileSync(modeFile, 'utf8'); }
    catch (err) { if (err.code === 'ENOENT') return 'default'; throw err; }
  })();
  const send = (value, afterFlush) =>
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n', afterFlush);
  const config = current => [{
    id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: current,
    options: [{ value: 'fixture-default', name: 'Default' }, { value: model, name: 'Selected' }],
  }];
  const input = createInterface({ input: process.stdin, terminal: false });
  input.on('line', line => {
    const message = JSON.parse(line);
    appendFileSync(trace, JSON.stringify({ pid: process.pid, message }) + '\n');
    const result = value => send({ id: message.id, result: value });
    switch (message.method) {
      case 'initialize':
        result({ protocolVersion: 1, agentInfo: { name: 'Kimi Code CLI', version: '2.10.1' } });
        break;
      case 'session/new':
        result({ sessionId, modes: { currentModeId: mode, availableModes: [{ id: mode, name: mode }] },
          configOptions: config('fixture-default') });
        break;
      case 'session/set_config_option':
        result({ configOptions: config(message.params.value) });
        break;
      case 'session/prompt': {
        const prompt = message.params.prompt[0].text;
        if (prompt === 'Kimi fixture waits for permission') {
          send({ id: 'fixture-approval', method: 'session/request_permission',
            params: { sessionId, toolCall: { toolCallId: 'fixture-tool', title: 'Read fixture file' },
              options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject', name: 'Reject once', kind: 'reject_once' }] } });
          return;
        }
        if (prompt === 'Kimi fixture RPC error') {
          send({ id: message.id, error: { code: -32603, message: 'Synthetic vendor error' } });
          return;
        }
        const contents = readFileSync('kimi-sample.txt', 'utf8');
        console.error('Not a report; vendor stderr is not the structured output');
        const update = { method: 'session/update', params: { sessionId: prompt === 'Kimi fixture foreign session' ? 'foreign' : sessionId,
          update: { sessionUpdate: 'agent_message_chunk', messageId: 'fixture-message',
            content: { type: 'text', text: contents } } } };
        // These cases simulate a CLI that exits without a valid prompt result.
        // Flush the last event and exit rather than waiting on the Bridge's stdin.
        const exitAfterOutput = () => process.exit(0);
        if (prompt === 'Kimi fixture truncated') {
          send(update, exitAfterOutput);
          break;
        }
        send(update);
        if (prompt === 'Kimi fixture wrong request') {
          send({ id: 999, result: { stopReason: 'end_turn' } }, exitAfterOutput);
        } else {
          result({ stopReason: prompt === 'Kimi fixture refused' ? 'refusal' : 'end_turn' });
        }
        break;
      }
      case 'session/close': result({}); break;
      default:
        // Unsolicited client approval responses and unexpected RPC calls are
        // recorded above, then left pending for the behavioral assertions.
        break;
    }
  });
};
