// Pack panel/ into panel.tgz so the sidebar panel can be installed as a local plugin.
//
//   node scripts/pack-panel.mjs [outFile]
//
// The archive keeps the top-level `panel/` directory, which matches the package
// layout expected by `dsh plugin add ./panel.tgz`.
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, process.argv[2] || 'panel.tgz');

if (!existsSync(path.join(root, 'panel', 'package.json'))) {
  console.error('panel/package.json not found - run this from a checkout of dsh-test-pilot-local.');
  process.exit(1);
}

if (existsSync(out)) rmSync(out);

const result = spawnSync('tar', ['-czf', out, 'panel'], { cwd: root, stdio: 'inherit' });
if (result.error || result.status !== 0) {
  console.error('tar failed; pack panel/ manually: tar -czf panel.tgz panel');
  process.exit(result.status || 1);
}

console.log(`packed ${out}`);
