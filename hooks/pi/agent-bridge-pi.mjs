import { spawn } from 'node:child_process';

export default function agentBridgePiExtension(pi) {
  const bridgeBin = (process.env.AGENT_BRIDGE_BIN || '').trim();
  const sessionId = (process.env.AGENT_BRIDGE_SESSION_ID || '').trim();
  if (!bridgeBin || !sessionId) {
    return;
  }

  const emit = (hookEventName, extra = {}) => {
    try {
      const payload = JSON.stringify({
        hook_event_name: hookEventName,
        session_id: sessionId,
        cwd: process.cwd(),
        ...extra,
      });
      const child = spawn(bridgeBin, ['__hook', '--worker', 'pi'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
        detached: true,
      });
      child.on('error', () => {});
      child.stdin.on('error', () => {});
      child.stdin.end(payload);
      child.unref();
    } catch {
      // Strictly fail-open: never disrupt the Pi worker session.
    }
  };

  pi.on('session_start', () => emit('SessionStart'));
  pi.on('input', () => emit('UserPromptSubmit'));
  pi.on('tool_execution_start', (event) =>
    emit('PreToolUse', event?.toolName ? { tool_name: event.toolName } : {})
  );
  pi.on('tool_execution_end', (event) =>
    emit('PostToolUse', event?.toolName ? { tool_name: event.toolName } : {})
  );
  pi.on('ui_prompt_start', (event) =>
    emit('PermissionRequest', {
      message: event?.title || event?.message || 'ui_prompt',
    })
  );
  pi.on('ui_prompt_end', () => emit('PostToolUse'));
  pi.on('agent_settled', () => emit('Stop'));
  pi.on('session_before_compact', () => emit('PreCompact'));
  pi.on('session_compact', () => emit('PostCompact'));
  pi.on('session_shutdown', () => emit('SessionEnd'));
}
