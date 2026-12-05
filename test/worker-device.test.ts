// What a worker says it can do: the Repos view's abilities only where git is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceInfoBuilder } from '../src/worker/device.ts';

const source = (git?: string) => deviceInfoBuilder({
  deviceId: 'dev-1', deviceName: 'workstation', roots: ['/home/alex/projects'], uploadFolder: '/home/alex/Downloads',
  sessionTools: false, clis: () => [], git: () => git, tailscale: async () => undefined,
});

test('a device with git says what the Repos view may do there; one without says none of it', async () => {
  const withGit = await source('/usr/bin/git')();
  for (const can of ['repos', 'commits', 'sync', 'findFiles', 'createFiles', 'discardChanges', 'switchBranches', 'discardLeft', 'compareBranches', 'commitEmail'] as const) {
    assert.equal(withGit[can], true, can);
  }
  assert.equal(withGit.githubHealth, true);
  const without = await source(undefined)();
  assert.equal(without.repos, undefined);
  assert.equal(without.commits, undefined);
  assert.equal(without.sync, undefined);
  assert.equal(without.sessionTools, undefined);
});
