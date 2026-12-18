import { lstatSync, realpathSync, readFileSync, readdirSync, writeFileSync, mkdirSync, openSync, closeSync, fstatSync, ftruncateSync, constants } from 'node:fs';
import { resolve, relative, dirname, join, isAbsolute, sep } from 'node:path';

function beneath(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function normalizePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.includes(String.fromCharCode(92)) || pattern.includes(':') || pattern.startsWith('/') || pattern.split('/').some(p => p === '..' || p === '.' || !p)) throw new Error('Policy scopes must be relative POSIX paths');
  return pattern;
}

function matches(path, patterns) {
  return patterns.some(pattern => {
    const expr = pattern.split('/').map(part => part === '**' ? '.*' : [...part].map(c => c === '*' ? '[^/]*' : String.fromCharCode(92) + 'u{' + c.codePointAt(0).toString(16) + '}').join('')).join('/');
    return new RegExp('^' + expr + '$', 'u').test(path);
  });
}

export function loadPolicy(path, cwd) {
  const policy = JSON.parse(readFileSync(path, 'utf8'));
  const root = realpathSync(cwd);
  if (policy.version !== 1 || !['auditor', 'implementer'].includes(policy.role) || typeof policy.root !== 'string' || realpathSync(policy.root) !== root || beneath(root, realpathSync(path))) throw new Error('Invalid policy, root, or controller-owned policy location');
  if (!Array.isArray(policy.read) || !policy.read.length || !Array.isArray(policy.write)) throw new Error('Explicit scopes required');
  policy.read.forEach(normalizePattern);
  policy.write.forEach(normalizePattern);
  if (policy.role === 'auditor' && policy.write.length) throw new Error('Auditor must be read-only');
  return Object.freeze({ ...policy, root });
}

function checkedPath(policy, input, write, directory = false) {
  if (typeof input !== 'string' || !input || input.includes(String.fromCharCode(92)) || input.includes(':') || isAbsolute(input) || input.split('/').some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || ['.git', '.pi'].includes(p.toLowerCase()))) throw new Error('Invalid relative path');
  if (write && policy.role !== 'implementer') throw new Error('Read-only role');
  if (!directory && !matches(input, write ? policy.write : policy.read)) throw new Error('Outside scope');
  const path = resolve(policy.root, input);
  if (!beneath(policy.root, path)) throw new Error('Outside root');
  let current = policy.root;
  for (const part of input.split('/')) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !beneath(policy.root, realpathSync(current)) || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) throw new Error('Links and special files are forbidden');
    } catch (error) {
      if (error.code !== 'ENOENT' || !write) throw error;
    }
  }
  return path;
}

function readBoundedFile(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (fstatSync(fd).size > 1024 * 1024) throw new Error('File exceeds 1 MiB');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function operate(policy, operation, input) {
  if (operation === 'list') {
    const base = input.path ? checkedPath(policy, input.path, false, true) : policy.root;
    const found = [];
    function visit(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const path = join(dir, entry.name);
        const name = relative(policy.root, path).replaceAll(String.fromCharCode(92), '/');
        if (entry.isDirectory()) visit(checkedPath(policy, name, false, true));
        else if (entry.isFile() && matches(name, policy.read)) {
          checkedPath(policy, name, false);
          found.push(name);
          if (found.length > 10000) throw new Error('Listing limit exceeded');
        }
      }
    }
    visit(base);
    return found;
  }
  if (!['read', 'write', 'edit'].includes(operation)) throw new Error('Unsupported operation');
  const write = operation !== 'read';
  const path = checkedPath(policy, input.path, write);
  if (operation === 'read') return readBoundedFile(path);
  let content = input.content;
  if (operation === 'edit') {
    const original = readBoundedFile(path);
    if (typeof input.oldText !== 'string' || !input.oldText || typeof input.newText !== 'string' || original.split(input.oldText).length !== 2) throw new Error('Edit requires exactly one match');
    content = original.replace(input.oldText, () => input.newText);
  }
  if (typeof content !== 'string' || Buffer.byteLength(content) > 1024 * 1024) throw new Error('Invalid or oversized content');
  mkdirSync(dirname(path), { recursive: true });
  checkedPath(policy, input.path, true);
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW || 0), 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Not a regular unlinked file');
    ftruncateSync(fd, 0);
    writeFileSync(fd, content);
  } finally { closeSync(fd); }
  return 'Written';
}

export default function restrictedTools(pi) {
  pi.registerFlag('audit-policy', { description: 'Controller-owned role policy', type: 'string' });
  let policy;
  const names = [];
  for (const operation of ['read', 'list', 'write', 'edit']) {
    const name = 'audit_' + operation;
    names.push(name);
    const properties = operation === 'edit' ? { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } } : operation === 'write' ? { path: { type: 'string' }, content: { type: 'string' } } : { path: { type: 'string' } };
    pi.registerTool({ name, label: name, description: 'Scoped ' + operation + ' within the assigned replica', parameters: { type: 'object', properties, required: operation === 'list' ? [] : Object.keys(properties), additionalProperties: false },
      async execute(_id, input) {
        if (!policy) throw new Error('Policy not initialized');
        const value = operate(policy, operation, input);
        return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], details: {} };
      },
    });
  }
  pi.on('session_start', (_event, context) => {
    policy = undefined;
    const path = pi.getFlag('audit-policy');
    const session = (process.env.AGENT_BRIDGE_SESSION_ID || '').trim();
    if (!path || !session) throw new Error('Policy path and session ID are required');
    const loaded = loadPolicy(path, context.cwd);
    pi.setActiveTools(loaded.role === 'auditor' ? names.slice(0, 2) : names);
    writeFileSync(path + '.ready', JSON.stringify({ version: loaded.version, session, role: loaded.role, root: loaded.root }), { flag: 'wx', mode: 0o600 });
    policy = loaded;
  });
  pi.on('tool_call', event => {
    if (!policy || !names.includes(event.toolName) || (policy.role === 'auditor' && !names.slice(0, 2).includes(event.toolName))) return { block: true, reason: 'Role policy forbids this tool' };
  });
  pi.on('user_bash', () => ({
    result: {
      output: 'Role policy forbids user shell commands (! and !!)',
      exitCode: 1,
      cancelled: false,
      truncated: false,
    },
  }));
}
