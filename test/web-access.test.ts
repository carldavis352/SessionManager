import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_AREAS } from '../src/shared/protocol/index.ts';
import { accessSummary, presetOf, sentence, toolsGiven, withBrought } from '../web/src/logic/access.ts';

const name = (id: string) => ({ acme: 'Acme Co', beta: 'Beta Ltd' } as Record<string, string>)[id] ?? id;

test('a preset is found whatever order and whatever a part brings', () => {
  assert.equal(presetOf(['tasks:write']), 'tasks');
  assert.equal(presetOf(['tasks:read']), 'custom');
  assert.equal(presetOf([...TOOL_AREAS].reverse()), 'everything');
  assert.deepEqual(withBrought(['sessions:control']), ['sessions:read', 'sessions:control']);
});

test('the summary says parts, companies and computer', () => {
  assert.equal(accessSummary(undefined, name), 'Everything');
  assert.equal(accessSummary({ areas: [...TOOL_AREAS] }, name), 'Everything');
  assert.equal(accessSummary({ areas: ['tasks:read', 'tasks:write'], companies: ['acme'] }, name), 'Tasks only · Acme Co');
  assert.equal(accessSummary({ areas: ['skills:write'], ownComputer: true }, name), 'write skills · its own computer only');
});

test('the tools listed for some parts are only those that work with them', () => {
  const lines = (access: Parameters<typeof toolsGiven>[0]) => toolsGiven(access).map(t => t.what);
  // Tasks only: no carrying on a task in a session (that runs one), no filing repositories (that reads them).
  const tasks = lines({ areas: ['tasks:read', 'tasks:write'] });
  assert.ok(tasks.includes('add and update tasks and notes'));
  assert.ok(!tasks.includes('carry on a task in a session'));
  assert.ok(!tasks.includes('file repositories'));
  assert.ok(tasks.includes('add companies'));
  // Tasks and sessions: both, and a limit to some companies takes adding companies away.
  const lead = lines({ areas: ['sessions:control', 'tasks:write'], companies: ['c1'] });
  assert.ok(lead.includes('carry on a task in a session'));
  assert.ok(lead.includes('file repositories'));
  assert.ok(!lead.includes('add companies'));
  assert.equal(sentence('Reviews finished tasks'), 'Reviews finished tasks.');
  assert.equal(sentence('Done already.'), 'Done already.');
});
