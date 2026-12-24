// A page that opens a session late gets the modes its CLI switched on long ago (its own screen,
// mouse reports, paste mode), and a full-screen CLI whose kept output is only small changes is
// asked to draw its whole screen again. Modelled on what a full-screen CLI prints on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TermModes } from '../src/shared/termmodes.ts';
import { REPLAY_MAX, Terminal, snapshotOf } from '../src/manager/hub/terminal.ts';
import { REPAINT_BACK_MS } from '../src/manager/hub/dashboards.ts';
import { TerminalOutput } from '../src/worker/sessions/output.ts';
import { browser, device, makeHub, session, sid, until, worker } from './manager-helpers.ts';

const settled = () => new Promise(resolve => setImmediate(resolve));

/** How such a CLI starts: modes, a clear, then its screen. */
const START = '\x1b[?9001h\x1b[?1004h\x1b[?25l\x1b[2J\x1b[m\x1b[H\x1b]0;cli\x07\x1b[?25h\x1b[?1049h\x1b[?1003;1006h\x1b[?2004h> ready\r\n';
/** Then only small changes: a spinner redrawn in place, again and again. */
const spinner = (n: number) => Array.from({ length: n }, (_, i) => `\x1b[?2026h\x1b[5;3H${'-\\|/'[i % 4]}\x1b[?2026l`).join('');

test('the modes a CLI switched on are followed, in order, across pieces of output', () => {
  const modes = new TermModes();
  assert.equal(modes.prefix(), '');
  modes.feed(START);
  assert.equal(modes.altScreen, true);
  assert.equal(modes.prefix(), '\x1b[?1049h\x1b[?1004h\x1b[?1003h\x1b[?1006h\x1b[?2004h');

  // Switched off again: gone from the prefix. The cursor hidden is a change from a fresh terminal.
  modes.feed('\x1b[?2004l\x1b[?25l\x1b=');
  assert.equal(modes.prefix(), '\x1b[?1049h\x1b[?1004h\x1b[?1003h\x1b[?1006h\x1b[?25l\x1b=');

  // A switch cut in two between pieces of output still counts.
  modes.feed('text \x1b[?10');
  modes.feed('49l more');
  assert.equal(modes.altScreen, false);

  // Modes nobody follows are left out; a reset forgets everything.
  modes.feed('\x1b[?9001h\x1b[?2026h');
  assert.ok(!modes.prefix().includes('9001') && !modes.prefix().includes('2026'));
  modes.feed('\x1bc');
  assert.equal(modes.prefix(), '');
});

test("the manager's snapshot puts the modes in front, and says when its tail is not a whole screen", () => {
  const t = new Terminal();
  for (const piece of [START, spinner(40)]) { t.buffer.append(piece); t.modes.feed(piece); }
  // Short: the whole output is there, so it draws from scratch.
  let shot = snapshotOf(t);
  assert.equal(shot.whole, true);
  assert.ok(shot.data.startsWith('\x1b[?1049h\x1b[?1004h\x1b[?1003h\x1b[?1006h\x1b[?2004h'));

  // Long after: the kept tail is only the spinner, with the modes in front of it all the same.
  const more = spinner(Math.ceil(REPLAY_MAX / 20) + 100);
  t.buffer.append(more);
  t.modes.feed(more);
  shot = snapshotOf(t);
  assert.equal(shot.whole, false);
  assert.ok(!shot.data.includes('ready'));
  assert.ok(shot.data.startsWith('\x1b[?1049h\x1b[?1004h\x1b[?1003h\x1b[?1006h\x1b[?2004h'));
});

test("the worker's snapshot has the modes in front too (for a manager that has nothing kept)", () => {
  const sent: string[] = [];
  const out = new TerminalOutput(data => sent.push(data), 1);
  out.write(START);
  out.write(spinner(Math.ceil(80_000 / 20)));
  const shot = out.snapshotNow();
  assert.ok(shot.startsWith('\x1b[?1049h\x1b[?1004h\x1b[?1003h\x1b[?1006h\x1b[?2004h'), JSON.stringify(shot.slice(0, 80)));
  out.dispose();
});

test('a full-screen CLI with only small changes kept is asked to redraw when a page opens it, at most so often', async () => {
  const hub = makeHub();
  const w = worker(hub);
  const S = sid(1);
  w.hello(device(), [session({ id: S })]);
  await settled(); // the empty screen the fake worker sends for its hello
  hub.workerMessage(w.link, { type: 'output', sessionId: S, data: START });
  hub.workerMessage(w.link, { type: 'output', sessionId: S, data: spinner(Math.ceil(REPLAY_MAX / 20) + 100) });
  hub.flush();
  const resizes = () => w.received.filter(m => m.type === 'resize');

  hub.ctx.terminal(S).size = { cols: 120, rows: 32 }; // a page has shown it before
  const a = browser();
  hub.addBrowser(a.link);
  hub.browserMessage(a.link, { type: 'subscribe', sessionId: S });
  const shot = a.of('snapshot').at(-1)!;
  assert.ok(shot.data.startsWith('\x1b[?1049h'));
  // One column narrower, then its size back: the CLI draws its whole screen for that.
  assert.deepEqual(resizes().map(m => m.type === 'resize' && m.cols), [119]);
  await until(() => resizes().length === 2, REPAINT_BACK_MS * 20);
  assert.deepEqual(resizes().map(m => m.type === 'resize' && [m.cols, m.rows]), [[119, 32], [120, 32]]);

  // Another page straight after: its snapshot, but no second redraw so soon.
  const b = browser();
  hub.addBrowser(b.link);
  hub.browserMessage(b.link, { type: 'subscribe', sessionId: S });
  assert.equal(b.of('snapshot').length, 1);
  assert.equal(resizes().length, 2);

  // Once it has drawn its whole screen, a page opening it needs nothing more.
  hub.workerMessage(w.link, { type: 'output', sessionId: S, data: '\x1b[2J\x1b[H> ready again' });
  const c = browser();
  hub.addBrowser(c.link);
  hub.browserMessage(c.link, { type: 'subscribe', sessionId: S });
  assert.ok(c.of('snapshot').at(-1)!.data.endsWith('> ready again'));
  assert.equal(resizes().length, 2);
  hub.close();
});

test('a CLI that prints into the normal terminal is never asked to redraw', async () => {
  const hub = makeHub();
  const w = worker(hub);
  const S = sid(2);
  w.hello(device(), [session({ id: S })]);
  await settled();
  hub.workerMessage(w.link, { type: 'output', sessionId: S, data: '\x1b[?2004h\x1b[?25l' + 'a line of output\r\n'.repeat(8000) });
  const a = browser();
  hub.addBrowser(a.link);
  hub.browserMessage(a.link, { type: 'subscribe', sessionId: S });
  assert.ok(a.of('snapshot').at(-1)!.data.startsWith('\x1b[?25l\x1b[?2004h') || a.of('snapshot').at(-1)!.data.startsWith('\x1b[?2004h\x1b[?25l'));
  assert.equal(w.received.filter(m => m.type === 'resize').length, 0);
  hub.close();
});

test('a session running since before the manager started is drawn afresh at the size of the first page', async () => {
  const hub = makeHub();
  const w = worker(hub);
  const S = sid(3);
  w.hello(device(), [session({ id: S })]);
  await settled();
  // Drawn 180 wide, its full-screen switch long gone from what the worker kept.
  hub.workerMessage(w.link, { type: 'snapshot', sessionId: S, data: spinner(4000) });
  const resizes = () => w.received.flatMap(m => (m.type === 'resize' ? [[m.cols, m.rows]] : []));

  const a = browser();
  hub.addBrowser(a.link);
  hub.browserMessage(a.link, { type: 'subscribe', sessionId: S });
  // No made-up size, and the CLI is not put at one.
  const shot = a.of('snapshot').at(-1)!;
  assert.ok(!('cols' in shot) && !('rows' in shot));
  assert.deepEqual(resizes(), []);

  // The page says its size, the very one the terminal has: a plain resize would draw nothing.
  hub.browserMessage(a.link, { type: 'resize', sessionId: S, cols: 180, rows: 67 });
  await until(() => resizes().length === 2, REPAINT_BACK_MS * 20);
  assert.deepEqual(resizes(), [[179, 67], [180, 67]]);

  // Known from now on: pages are told it, and a resize is only a resize.
  const b = browser();
  hub.addBrowser(b.link);
  hub.browserMessage(b.link, { type: 'subscribe', sessionId: S });
  assert.deepEqual([b.of('snapshot').at(-1)!.cols, b.of('snapshot').at(-1)!.rows], [180, 67]);
  hub.browserMessage(b.link, { type: 'resize', sessionId: S, cols: 100, rows: 40 });
  assert.deepEqual(resizes().slice(2), [[100, 40]]);
  hub.close();
});
