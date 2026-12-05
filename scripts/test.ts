// Runs the unit tests in two steps: the ordinary files in parallel, then the *.perf.test.ts files
// one at a time with the machine to themselves. A latency test measures the machine as much as the
// code, so it must not compete with a dozen other test files for the CPU. Extra arguments (such as
// --test-name-pattern) are passed to node's test runner.
import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';

const extra = process.argv.slice(2);
const all = globSync('test/**/*.test.ts').map(f => f.replaceAll('\\', '/')).sort();
const perf = all.filter(f => f.endsWith('.perf.test.ts'));
const rest = all.filter(f => !f.endsWith('.perf.test.ts'));

let failed = false;
for (const [files, flags] of [[rest, []], [perf, ['--test-concurrency=1']]] as const) {
  if (!files.length) continue;
  const run = spawnSync(process.execPath, ['--test', ...flags, ...extra, ...files], { stdio: 'inherit' });
  if (run.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
