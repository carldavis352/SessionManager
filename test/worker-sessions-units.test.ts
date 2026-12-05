// The small pieces sessions are made of: npm shims, terminal snapshots and the numbered conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatLog } from '../src/worker/sessions/chatlog.ts';
import { MAX_SNAPSHOT, TerminalOutput, screenTail } from '../src/worker/sessions/output.ts';
import { cmdSafe, forgetShims, resolveCommand, viaCmdExe } from '../src/worker/sessions/shim.ts';

// What npm writes for a package's command on Windows (cmd-shim).
const npmShim = (script: string) => [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`, '',
].join('\r\n');

test('an npm shim is run as node and its script, so cmd.exe never reads the arguments', { skip: process.platform !== 'win32' && 'npm .cmd shims are read with Windows paths, on Windows only' }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-shim-')));
  try {
    const script = join(base, 'node_modules', 'example-cli', 'cli.js');
    mkdirSync(join(base, 'node_modules', 'example-cli'), { recursive: true });
    writeFileSync(script, '');
    writeFileSync(join(base, 'example.cmd'), npmShim('node_modules\\example-cli\\cli.js'));
    const prompt = 'fix "this" & echo %PATH% | more';
    forgetShims();
    const command = await resolveCommand(join(base, 'example.cmd'), ['--model', 'x', prompt]);
    assert.deepEqual(command, { file: process.execPath, args: [script, '--model', 'x', prompt], viaCmd: false });
    // A node.exe beside the shim is the one npm would use.
    writeFileSync(join(base, 'node.exe'), '');
    forgetShims();
    assert.equal((await resolveCommand(join(base, 'example.cmd'), [])).file, join(base, 'node.exe'));
    // A shim that points outside its folder, or at nothing, is not trusted: cmd.exe with plain words only.
    writeFileSync(join(base, 'escape.cmd'), npmShim('..\\elsewhere\\cli.js'));
    assert.equal((await resolveCommand(join(base, 'escape.cmd'), [], 'cmd.exe')).viaCmd, true);
    writeFileSync(join(base, 'missing.cmd'), npmShim('node_modules\\gone\\cli.js'));
    assert.equal((await resolveCommand(join(base, 'missing.cmd'), [], 'cmd.exe')).viaCmd, true);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('a shim that cannot be read goes through cmd.exe only with plain words, each quoted', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-shim-cmd-')));
  try {
    const shim = join(base, 'odd tool.cmd');
    writeFileSync(shim, '@echo off\r\nsomething-else.exe %*\r\n');
    const inner = `""${shim}" "--resume" "abc""`;
    assert.deepEqual(await resolveCommand(shim, ['--resume', 'abc'], 'cmd.exe'),
      { file: 'cmd.exe', args: ['/d', '/s', '/c', inner], viaCmd: true, line: `/d /s /c ${inner}` });
    for (const bad of ['a & calc', '"quoted"', '%USERPROFILE%', 'x|y', 'a^b', 'line\nbreak', '!x!']) {
      assert.equal(cmdSafe(bad), false, bad);
      await assert.rejects(resolveCommand(shim, [bad], 'cmd.exe'), /cmd\.exe/);
    }
    // A path cmd.exe would take apart is refused before anything starts.
    assert.throws(() => viaCmdExe(join(base, 'a&calc.cmd'), [], 'cmd.exe'), /path holds characters/);
    assert.throws(() => viaCmdExe(join(base, '%x%.cmd'), [], 'cmd.exe'), /path holds characters/);
    // Not a shim: started as it is.
    assert.deepEqual(await resolveCommand('/usr/bin/claude', ['a & b']), { file: '/usr/bin/claude', args: ['a & b'], viaCmd: false });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('through cmd.exe a folder ending in a backslash does not swallow the arguments after it', () => {
  const { args } = viaCmdExe('C:\\tools\\odd.cmd', ['--add-dir', 'D:\\', '--add-dir', 'C:\\a b\\', 'go'], 'cmd.exe');
  const inner = args[3]!;
  assert.equal(inner, '""C:\\tools\\odd.cmd" "--add-dir" "D:\\\\" "--add-dir" "C:\\a b\\\\" "go""');
  // What the program the .cmd starts reads, by the usual Windows rules, once cmd.exe took the outer quotes off.
  assert.deepEqual(windowsArgv(inner.slice(1, -1)), ['C:\\tools\\odd.cmd', '--add-dir', 'D:\\', '--add-dir', 'C:\\a b\\', 'go']);
});

/** A command line split as the Microsoft C runtime does (backslashes before a quote escape it in pairs). */
function windowsArgv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let any = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '\\') {
      let n = 0;
      while (line[i] === '\\') { n++; i++; }
      if (line[i] === '"') { cur += '\\'.repeat(Math.floor(n / 2)); if (n % 2) { cur += '"'; } else { quoted = !quoted; any = true; } }
      else { cur += '\\'.repeat(n); i--; }
    } else if (c === '"') { quoted = !quoted; any = true; }
    else if ((c === ' ' || c === '\t') && !quoted) { if (cur || any) out.push(cur); cur = ''; any = false; }
    else cur += c;
  }
  if (cur || any) out.push(cur);
  return out;
}

test('a snapshot is a bounded tail that starts where the screen was last cleared', () => {
  assert.equal(screenTail('old stuff\x1b[2Jnew screen'), '\x1b[2Jnew screen');
  assert.equal(screenTail('plain lines\r\nmore'), 'plain lines\r\nmore');
  // Too long: cut near the limit, at a line break or escape, never more than the limit.
  const long = `${'x'.repeat(100)}\n`.repeat(2000);
  const tail = screenTail(long);
  assert.ok(tail.length <= MAX_SNAPSHOT);
  assert.match(tail, /^\n?x{100}\n/, 'starts on a whole line');
  // A full-screen CLI still in its own screen gets it switched on again when the cut left it out.
  const alt = `\x1b[?1049h${'y'.repeat(70_000)}\x1b[2Jdrawn`;
  assert.equal(screenTail(alt), '\x1b[?1049h\x1b[2Jdrawn');
  assert.equal(screenTail(`\x1b[?1049hfull\x1b[?1049lback\x1b[2Jnormal`), '\x1b[2Jnormal');
});

test('output is batched, counted and kept bounded', async () => {
  const sent: [string, number][] = [];
  const out = new TerminalOutput((data, end) => sent.push([data, end]), 5);
  out.write('a');
  out.write('bc');
  assert.deepEqual(sent, [], 'nothing until the batch is due');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent, [['abc', 3]]);
  for (let i = 0; i < 400; i++) out.write(`${'z'.repeat(1023)}\n`);
  assert.ok(out.buffer.length <= 256 * 1024);
  assert.equal(out.end, 3 + 400 * 1024);
  // A snapshot stands in for what is still waiting, which is not sent as well.
  out.write('pending');
  assert.ok(out.snapshotNow().endsWith('pending'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent.length, 1);
  out.dispose();
});

test('a flood is not handed on whole: a snapshot of the screen goes in its place', async () => {
  const sent: [number, number, boolean][] = [];
  const out = new TerminalOutput((data, end, snapshot) => sent.push([data.length, end, snapshot]), 5);
  for (let i = 0; i < 100; i++) out.write('y'.repeat(8 * 1024));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0]![2], true);
  assert.ok(sent[0]![0] <= MAX_SNAPSHOT);
  assert.equal(sent[0]![1], 100 * 8 * 1024);
  out.write('calm');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent[1], [4, 100 * 8 * 1024 + 4, false], 'then output as before');
  out.dispose();
});

test('the conversation is numbered so a reconnect sends only what is missing', () => {
  const log = new ChatLog(3);
  const m = (text: string) => ({ role: 'user' as const, text });
  const opened = log.open({ messages: [m('a'), m('b')], reset: false });
  assert.deepEqual([opened.replace, opened.upTo, opened.messages.length], [true, 3, 2]);
  assert.equal(log.add({ messages: [], reset: false }), undefined);
  assert.deepEqual(log.add({ messages: [m('c')], reset: false }), { messages: [m('c')], upTo: 4 });
  assert.deepEqual(log.since(3), { messages: [m('c')], upTo: 4 });
  assert.equal(log.since(4), undefined);
  // Older than what is kept, or from before the conversation was opened: everything, replacing.
  log.add({ messages: [m('d'), m('e')], reset: false });
  assert.deepEqual(log.history.map(x => x.text), ['c', 'd', 'e']);
  assert.deepEqual(log.since(4), { messages: [m('d'), m('e')], upTo: 6 });
  assert.deepEqual(log.since(2)?.replace, true);
  assert.deepEqual(log.since(0)?.messages.map(x => x.text), ['c', 'd', 'e']);
  // A reset: what the manager had no longer holds, whatever its count.
  const reset = log.add({ messages: [m('x')], reset: true })!;
  assert.deepEqual([reset.replace, reset.upTo, reset.messages.map(x => x.text)], [true, 8, ['x']]);
  assert.equal(log.since(6)?.replace, true);
  assert.deepEqual(log.since(7), { messages: [m('x')], upTo: 8 });
  // Steps alone go with the last message.
  const steps = log.add({ messages: [], reset: false, steps: [{ id: 't1', tool: 'Bash' }] })!;
  assert.deepEqual([steps.messages, steps.steps?.length, steps.upTo], [[], 1, 8]);
});
