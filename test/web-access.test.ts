import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_AREAS } from '../src/shared/protocol/index.ts';
import { accessSummary, presetOf, withBrought } from '../web/src/logic/access.ts';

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
