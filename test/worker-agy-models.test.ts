// agy keeps no list of its models: the worker asks it now and then and keeps the answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agyModels, agySignedIn, agyVersion, refreshAgyModels } from '../src/worker/models.ts';

async function dirs() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sm-agy-models-')));
  return { home: join(base, 'home'), data: join(base, 'data'), cleanup: () => rm(base, { recursive: true, force: true }) };
}

test('agy\'s models are grouped by model with their efforts, and Gemini 4 Argon is the app\'s default', async () => {
  const d = await dirs();
  try {
    const listed = 'Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-4-argon-high\tGemini 4 Argon (High)\ngemini-4-argon-low\tGemini 4 Argon (Low)\n' +
      'gemini-3.8-flash-high\tGemini 3.8 Flash (High)\ngpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n' +
      // A model of its own, whose "(Argon)" is no effort.
      'gemini-pro-orchestrator-g1-pro\tOrchestrator (Argon)\n';
    const asked: string[][] = [];
    const run = async (_path: string, args: string[]) => { asked.push(args); return { out: args[0] === '--version' ? '1.4.2\n' : listed, signedOut: false }; };
    await refreshAgyModels('agy', d.home, d.data, run);
    assert.equal(agyVersion(), '1.4.2');
    assert.deepEqual(await agyModels(d.home, d.data), {
      models: [
        { id: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'] },
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: ['high'] },
        { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', efforts: ['medium'] },
        { id: 'gemini-pro-orchestrator-g1-pro', name: 'Orchestrator (Argon)', efforts: [] },
      ],
      efforts: ['low', 'medium', 'high'],
      defaultModel: 'gemini-4-argon',
    });
    // Not asked again for hours, unless agy is updated.
    await refreshAgyModels('agy', d.home, d.data, run);
    assert.equal(asked.filter(a => a[0] === 'models').length, 1);
    // An update: asked again at once.
    const updated = async (path: string, args: string[]) => (args[0] === '--version' ? { out: '1.4.3\n', signedOut: false } : run(path, args));
    await refreshAgyModels('agy', d.home, d.data, updated);
    assert.equal(asked.filter(a => a[0] === 'models').length, 2);
    // Signed out (found on Check now): noted, and no models to offer.
    const out = async (_path: string, args: string[]) => ({ out: args[0] === '--version' ? '1.4.3\n' : 'Authentication required. Please visit the URL to log in:\n  https://accounts.example.com/…', signedOut: args[0] !== '--version' });
    await refreshAgyModels('agy', d.home, d.data, out, 0);
    assert.deepEqual(await agyModels(d.home, d.data), {});
    assert.equal(await agySignedIn(d.data), false);
  } finally {
    await d.cleanup();
  }
});

test('agy is asked again while it is signed out, and at once on Check now', async () => {
  const d = await dirs();
  try {
    assert.equal(await agySignedIn(d.data), undefined, 'not asked yet');
    let signedIn = false;
    let asked = 0;
    const run = async (_path: string, args: string[]) => {
      if (args[0] === '--version') return { out: '1.5.9\n', signedOut: false };
      asked++;
      return signedIn
        ? { out: 'Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\n', signedOut: false }
        : { out: 'Fetching available models...\nError: Please sign in to view available models.', signedOut: true };
    };
    await refreshAgyModels('agy', d.home, d.data, run);
    assert.equal(await agySignedIn(d.data), false);
    // Signed out: asked again the next time, not hours later, so a sign-in is noticed.
    signedIn = true;
    await refreshAgyModels('agy', d.home, d.data, run);
    assert.equal(await agySignedIn(d.data), true);
    assert.equal(asked, 2);
    // Signed in: not asked again for hours...
    await refreshAgyModels('agy', d.home, d.data, run);
    assert.equal(asked, 2);
    // ...unless the owner asks (Check now), which notices a sign-out too.
    signedIn = false;
    await refreshAgyModels('agy', d.home, d.data, run, 0);
    assert.equal(await agySignedIn(d.data), false);
    assert.equal(asked, 3);
  } finally {
    await d.cleanup();
  }
});

test('an answer that is neither models nor signed out keeps what there was; a failed run changes nothing', async () => {
  const d = await dirs();
  try {
    const good = async (_path: string, args: string[]) => ({ out: args[0] === '--version' ? '2.0.0\n' : 'gemini-4-argon-low\tGemini 4 Argon (Low)\n', signedOut: false });
    await refreshAgyModels('agy', d.home, d.data, good, 0);
    const garbled = async (_path: string, args: string[]) => ({ out: args[0] === '--version' ? '2.0.0\n' : 'something went wrong', signedOut: false });
    await refreshAgyModels('agy', d.home, d.data, garbled, 0);
    await refreshAgyModels('agy', d.home, d.data, async () => { throw new Error('not there'); }, 0);
    assert.deepEqual((await agyModels(d.home, d.data)).models?.map(m => m.id), ['gemini-4-argon']);
    assert.equal(await agySignedIn(d.data), true);
  } finally {
    await d.cleanup();
  }
});
