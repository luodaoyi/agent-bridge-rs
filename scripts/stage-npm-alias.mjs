import { cpSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function stageNpmAlias(root, destination = join(root, 'packages', 'agent-bridge-rs')) {
  for (const relative of ['bin/cli.js', 'bin/audit-controller.mjs', 'scripts/audit-controller.mjs',
    'scripts/audit-controller', 'docs/audit-controller.md', 'README.md', 'README-CN.md', 'LICENSE']) {
    const source = join(root, relative);
    const target = join(destination, relative);
    mkdirSync(dirname(target), { recursive: true });
    if (relative === 'scripts/audit-controller') {
      if (realpathSync(dirname(target)) === realpathSync(dirname(source))) {
        throw new Error('Alias staging must not overwrite the controller source directory');
      }
      rmSync(target, { recursive: true, force: true });
    }
    cpSync(source, target, { recursive: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stageNpmAlias(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
}
