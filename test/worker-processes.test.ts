// Reading the process list, and pacing the slow Windows lookup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowsTool } from '../src/worker/wintools.ts';
import { createWindowsProbe, parseEnviron, parseProcStat, parseTasklist, parseWindowsDetails, sameStart } from '../src/worker/processes.ts';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('process list parsing', () => {
  const names = parseTasklist('"claude.exe","17316","Console","1","412,000 K"\r\n"System Idle Process","0","Services","0","8 K"\r\n\r\n');
  assert.equal(names.get(17316), 'claude.exe');
  assert.equal(names.get(0), 'System Idle Process');
  const stat = parseProcStat('4242 (my (odd) name) S 4000 4242 4000 34816 4242 4194304 100 0 0 0 5 3 0 0 20 0 1 0 987654 1000000 200 18446744073709551615');
  assert.deepEqual(stat, { name: 'my (odd) name', parentPid: 4000, startTicks: 987654 });
  assert.equal(parseProcStat('no parentheses'), undefined);
  const environ = 'HOME=/tmp/run\0CLAUDE_CONFIG_DIR=/tmp/run/provider\0NOT_CLAUDE_CONFIG_DIR=/x\0';
  assert.equal(parseEnviron(environ, 'CLAUDE_CONFIG_DIR'), '/tmp/run/provider');
  assert.equal(parseEnviron(environ, 'MISSING'), undefined);
});

test('the PowerShell answer is read defensively', () => {
  const found = parseWindowsDetails('\uFEFF[{"pid":7,"name":"codex.exe","started":"2026-10-04T10:00:00Z","cwd":"C:\\\\work","ancestors":["pwsh.exe",3]},{"pid":"x"}]');
  assert.deepEqual([...found.keys()], [7]);
  assert.deepEqual(found.get(7)!.ancestors, ['pwsh.exe']);
  assert.equal(parseWindowsDetails('not json').size, 0);
  assert.equal(parseWindowsDetails('').size, 0);
});

test('PowerShell is started at most once per interval; pids asked meanwhile wait for the next run', async () => {
  let now = 0;
  const calls: string[][] = [];
  const run = async (file: string, args: string[]) => {
    calls.push([file, ...args]);
    const pids = args[args.indexOf('-Pids') + 1]!.split(',').map(Number);
    return JSON.stringify(pids.filter(p => p !== 13).map(pid => ({ pid, name: 'codex.exe', ancestors: ['pwsh.exe'] })));
  };
  const probe = createWindowsProbe({ run, minIntervalMs: 50, now: () => now, script: 'probe.ps1' });
  const first = await probe.details([11, 13]);
  assert.equal(probe.runs(), 1);
  assert.equal(first.get(11)!.name, 'codex.exe');
  assert.equal(first.get(13), null, 'looked at and not found');
  assert.equal(calls[0]![0], windowsTool('powershell'), 'Windows PowerShell by its full path');
  assert.ok(calls[0]!.includes('-NoProfile') && calls[0]!.includes('probe.ps1'));

  now = 10;
  const second = await probe.details([11, 12]);
  assert.equal(probe.runs(), 1, 'too soon for another PowerShell');
  assert.equal(second.has(12), false, 'not looked at yet');
  assert.equal(second.get(11)!.name, 'codex.exe', 'known ones come from what was found before');

  now = 60;
  await wait(70); // the queued lookup runs as soon as it is allowed
  assert.equal(probe.runs(), 2);
  assert.deepEqual(calls[1]!.slice(-1), ['12']);
  const third = await probe.details([11, 12]);
  assert.equal(probe.runs(), 2);
  assert.equal(third.get(12)!.pid, 12);
});

test('a failed lookup counts its pids as unknown rather than asking again and again', async () => {
  let runs = 0;
  const probe = createWindowsProbe({ run: async () => { runs++; throw new Error('denied'); }, minIntervalMs: 0, script: 'probe.ps1' });
  assert.equal((await probe.details([5])).get(5), null);
  await probe.details([5]);
  assert.equal(runs, 1);
});

test('two start times are one process only when both are known and agree to the second', () => {
  assert.equal(sameStart('2026-12-04T09:00:00.000Z', '2026-12-04T09:00:00.4+00:00'), true);
  assert.equal(sameStart('2026-12-04T09:00:00.000Z', '2026-12-04T09:00:05.000Z'), false);
  assert.equal(sameStart(undefined, '2026-12-04T09:00:00.000Z'), false);
  assert.equal(sameStart('2026-12-04T09:00:00.000Z', undefined), false);
});
