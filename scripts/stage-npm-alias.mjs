import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function stageNpmAlias(root, destination = join(root, 'packages', 'agent-bridge-rs')) {
  for (const relative of ['bin/cli.js', 'bin/audit-controller.mjs', 'scripts/audit-controller.mjs',
    'scripts/audit-controller', 'docs/audit-controller.md', 'README.md', 'README-CN.md', 'LICENSE']) {
    const target = join(destination, relative);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, relative), target, { recursive: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stageNpmAlias(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
}
