import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function stripYamlScalar(value) {
  return value.trim().replace(/\s+#.*$/, '').replace(/^(["'])(.*)\1$/, '$2');
}

function matchesMainBranch(pattern) {
  const regexBody = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${regexBody}$`).test('main');
}

function triggersMainPush(activeLines) {
  const onIndex = activeLines.findIndex((line) => /^(?:on|["']on["']):/.test(line));
  if (onIndex < 0) {
    return false;
  }

  const inline = activeLines[onIndex].replace(/^[^:]+:/, '').trim();
  if (inline) {
    if (inline.startsWith('[')) {
      return /\bpush\b/.test(inline);
    }
    if (inline.startsWith('{')) {
      if (!/\bpush\s*:/.test(inline)) {
        return false;
      }
      const branches = inline.match(/branches\s*:\s*\[([^\]]*)\]/);
      return (
        !branches ||
        branches[1].split(',').some((item) => matchesMainBranch(stripYamlScalar(item)))
      );
    }
    return stripYamlScalar(inline) === 'push';
  }

  let blockEnd = onIndex + 1;
  while (blockEnd < activeLines.length && (!activeLines[blockEnd].trim() || /^\s/.test(activeLines[blockEnd]))) {
    blockEnd += 1;
  }
  const onBlock = activeLines.slice(onIndex + 1, blockEnd);
  const pushIndex = onBlock.findIndex((line) => /^\s+push\s*:/.test(line));
  if (pushIndex < 0) {
    return false;
  }

  const pushIndent = onBlock[pushIndex].search(/\S/);
  const pushLines = [onBlock[pushIndex]];
  for (let i = pushIndex + 1; i < onBlock.length; i += 1) {
    if (onBlock[i].trim() && onBlock[i].search(/\S/) <= pushIndent) {
      break;
    }
    pushLines.push(onBlock[i]);
  }
  const pushText = pushLines.join('\n');

  if (
    /branches-ignore\s*:\s*\[\s*["']?main["']?\s*\]/.test(pushText) ||
    /branches-ignore\s*:\s*\n\s*-\s*["']?main["']?\s*(?:\n|$)/.test(pushText)
  ) {
    return false;
  }

  const branchLineIndex = pushLines.findIndex((line) => /\bbranches\s*:/.test(line));
  if (branchLineIndex < 0) {
    return !/\btags\s*:/.test(pushText);
  }

  const inlineBranches = pushLines[branchLineIndex].split(/branches\s*:/)[1].trim();
  const branchIndent = pushLines[branchLineIndex].search(/\S/);
  const blockBranches = [];
  for (const line of pushLines.slice(branchLineIndex + 1)) {
    if (line.trim() && line.search(/\S/) <= branchIndent && !/^\s*-/.test(line)) {
      break;
    }
    if (/^\s*-/.test(line)) {
      blockBranches.push(stripYamlScalar(line.replace(/^\s*-\s*/, '')));
    }
  }

  const patterns = inlineBranches
    ? inlineBranches.replace(/^\[|\]$/g, '').split(',').map(stripYamlScalar)
    : blockBranches;
  let included = false;
  for (const pattern of patterns) {
    if (matchesMainBranch(pattern.replace(/^!/, ''))) {
      included = !pattern.startsWith('!');
    }
  }
  return included;
}

export function validateWorkflows(rootDir, { requireCiGate = true } = {}) {
  const dir = join(rootDir, '.github', 'workflows');
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => /\.ya?ml$/i.test(name))
        .sort()
    : [];

  const errors = [];
  let hasCiGate = false;

  for (const file of files) {
    const raw = readFileSync(join(dir, file), 'utf8');
    const stripped = raw.split(/\r?\n/).map((line) => line.replace(/\s+#.*$/, ''));

    // Blank out literal/folded YAML block scalars (run: |, etc.) so embedded shell text never false-positives.
    let literalIndent;
    const activeLines = stripped.map((line) => {
      if (literalIndent !== undefined && line.trim() && line.search(/\S/) <= literalIndent) {
        literalIndent = undefined;
      }
      if (literalIndent !== undefined) {
        return '';
      }
      if (/:\s*[|>][-+\d]*\s*$/.test(line)) {
        literalIndent = line.search(/\S/);
      }
      return line;
    });

    const onMainPush = triggersMainPush(activeLines);
    let jobsIndent;
    let jobIndent;

    activeLines.forEach((line, index) => {
      if (/^jobs\s*:/.test(line)) {
        jobsIndent = 0;
        return;
      }
      if (jobsIndent !== undefined && line.trim()) {
        const indent = line.search(/\S/);
        if (indent <= jobsIndent) {
          jobsIndent = undefined;
        } else {
          jobIndent ??= indent;
          if (indent === jobIndent && /^\s*["']?ci-gate["']?\s*:/.test(line)) {
            hasCiGate = true;
          }
        }
      }

      const usesPattern = /(?:^\s*(?:-\s*)?|[{,]\s*)(?:uses|["']uses["'])\s*:\s*("[^"]*"|'[^']*'|[^,}\n]+)/g;
      for (const match of line.matchAll(usesPattern)) {
        const target = stripYamlScalar(match[1]);
        if (!target.startsWith('./') && !/^[^\s@]+\/[^\s@]+@[a-f\d]{40}$/i.test(target)) {
          errors.push(`.github/workflows/${file}:${index + 1}: external action must use a 40-hex SHA: ${target}`);
        }
      }

      if (
        onMainPush &&
        /(?:^\s*|[{,]\s*)(?:cancel-in-progress|["']cancel-in-progress["'])\s*:\s*(?:true|["']true["'])\s*(?:[,}]|$)/i.test(
          line
        )
      ) {
        errors.push(
          `.github/workflows/${file}:${index + 1}: unconditional cancel-in-progress: true is not allowed on main pushes`
        );
      }
    });
  }

  if (requireCiGate && !hasCiGate) {
    errors.push('Missing required ci-gate job in .github/workflows/*.yml');
  }

  return { ok: errors.length === 0, errors, checkedFiles: files.length };
}
