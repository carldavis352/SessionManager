// The model and effort a session starts with: as asked, else the owner's choice for its CLI where its
// device's CLI has it; and moved work keeps its model where the CLI there has it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CliInfo, DeviceInfo } from '../src/shared/protocol/index.ts';
import { device as base, makeHub, session, sid, worker } from './manager-helpers.ts';

const CODEX: CliInfo = {
  provider: 'codex', path: '/usr/bin/codex',
  models: [{ id: 'gpt-6.1-sol', efforts: ['low', 'high', 'ultra'] }, { id: 'gpt-6-luna', efforts: ['low', 'high'] }],
  efforts: ['low', 'high', 'ultra'],
};
const device = (id: string, name: string, over: Partial<DeviceInfo> = {}): DeviceInfo => base({
  id, name, hostname: name, arch: 'arm64', chooseModel: true,
  clis: [{ provider: 'claude', path: '/usr/bin/claude', models: [{ id: 'opus' }, { id: 'haiku' }], efforts: ['low', 'high'] }, CODEX, { provider: 'tmux', path: '/usr/bin/tmux' }],
  ...over,
});
const CWD = '/home/alex/projects/app';
const BY = { by: 't' };

function setup() {
  const hub = makeHub();
  let n = 0;
  const join = (info: DeviceInfo) => {
    const w = worker(hub, m => (m.type === 'start' ? session({
      id: sid(100 + ++n), deviceId: info.id, provider: m.provider, cwd: m.cwd, createdAt: new Date(Date.now() + n).toISOString(), startedBy: m.startedBy,
      ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}),
    }) : undefined));
    w.hello(info);
    return { ...w, last: () => { const s = w.of('start').at(-1)!; return [s.model, s.effort]; } };
  };
  const host = join(device('host', 'workstation'));
  // An older Codex there, without gpt-6.1-sol; and a worker from before models could be chosen.
  const pi = join(device('pi', 'pi-kitchen', { clis: [{ ...CODEX, models: [CODEX.models![1]!], efforts: ['low', 'high'] }] }));
  const old = join(device('old', 'laptop', { chooseModel: undefined, platform: 'win32', clis: [{ provider: 'codex', path: 'C:/codex.exe' }] }));
  return { hub, host, pi, old };
}

test('a session gets the model and effort asked for, or else the owner\'s choice for its CLI where its device has it', async () => {
  const { hub, host, pi, old } = setup();
  const start = (deviceId: string, extra: object = {}) =>
    hub.sessions.start(deviceId, { provider: 'codex', cwd: CWD, startedBy: 't', ...extra }, {}, BY);

  // Nothing chosen yet: the CLI's own.
  await start('host');
  assert.deepEqual(host.last(), [undefined, undefined]);

  assert.deepEqual(hub.models.setDefaults({ codex: { model: 'gpt-6.1-sol', effort: 'ultra' }, claude: { model: 'opus' } }),
    { codex: { model: 'gpt-6.1-sol', effort: 'ultra' }, claude: { model: 'opus' } });
  assert.deepEqual(hub.state().models!.codex, { model: 'gpt-6.1-sol', effort: 'ultra' });
  await start('host');
  assert.deepEqual(host.last(), ['gpt-6.1-sol', 'ultra']);
  // Its Codex does not have that model, and its own takes no such effort: the CLI's own there.
  await start('pi');
  assert.deepEqual(pi.last(), [undefined, undefined]);
  // A worker that cannot choose starts it as before.
  await start('old');
  assert.deepEqual(old.last(), [undefined, undefined]);

  // Asked for: as asked, '' for the CLI's own; a model on its own still takes the owner's effort where it can.
  await start('host', { model: 'gpt-6-luna', effort: 'low' });
  assert.deepEqual(host.last(), ['gpt-6-luna', 'low']);
  await start('host', { model: '', effort: '' });
  assert.deepEqual(host.last(), [undefined, undefined]);
  await start('host', { model: 'gpt-6-luna' });
  assert.deepEqual(host.last(), ['gpt-6-luna', undefined]);
  await assert.rejects(start('old', { model: 'gpt-6-luna' }), /too old to choose a model/);
  await assert.rejects(hub.sessions.start('host', { provider: 'tmux', cwd: '', model: 'x', startedBy: 't' }, {}, BY), /terminal has no model/);
  await assert.rejects(start('host', { model: 'a b' }), /not a model name/);
  // A terminal gets nothing of the owner's choice either.
  await hub.sessions.start('host', { provider: 'tmux', cwd: '', startedBy: 't' }, {}, BY);
  assert.deepEqual(host.last(), [undefined, undefined]);

  // Choices are words for a CLI, for AI CLIs only; empty puts a CLI back to its own.
  assert.throws(() => hub.models.setDefaults({ tmux: { model: 'x' } }), /not an AI CLI/);
  assert.throws(() => hub.models.setDefaults({ codex: { effort: 'Very high' } }), /not an effort level/);
  assert.deepEqual(hub.models.setDefaults({ codex: { model: '', effort: '' } }), { claude: { model: 'opus' } });
  hub.close();
});

test('moved work keeps its model where the CLI there has it', async () => {
  const { hub, host, pi } = setup();
  const s = await hub.sessions.start('host', { provider: 'codex', cwd: CWD, prompt: 'Fix it', model: 'gpt-6-luna', effort: 'high', startedBy: 't' }, {}, BY);
  assert.deepEqual([s.model, s.effort], ['gpt-6-luna', 'high']);
  hub.workerMessage(host.link, { type: 'messages', sessionId: s.id, messages: [{ role: 'user', text: 'Fix it' }, { role: 'assistant', text: 'On it.' }] });
  await hub.move.move(s.id, { deviceId: 'pi', cwd: CWD, stopOriginal: false }, BY);
  assert.deepEqual(pi.last(), ['gpt-6-luna', 'high']);
  // Its CLI there does not have the model: as the CLI is set there.
  const t = await hub.sessions.start('host', { provider: 'codex', cwd: CWD, prompt: 'Fix it', model: 'gpt-6.1-sol', startedBy: 't' }, {}, BY);
  hub.workerMessage(host.link, { type: 'messages', sessionId: t.id, messages: [{ role: 'user', text: 'Fix it' }] });
  await hub.move.move(t.id, { deviceId: 'pi', cwd: CWD, stopOriginal: false }, BY);
  assert.deepEqual(pi.last(), [undefined, undefined]);
  hub.close();
});
