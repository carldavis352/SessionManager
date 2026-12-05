// The Repos view: every repository on the connected devices, one repository's changes, history,
// files and branches, and what changes them (a save, an upload, a commit, a discard, fetch, pull,
// push, a switch). Reading is open to any token that signs in, as the session tools list
// repositories; whatever changes a repository or runs git against a remote is the owner's alone.
import type { ProviderName, RepoAsk, RepoPick } from '../../../shared/protocol/index.ts';
import { HubError } from '../../hub/errors.ts';
import type { Request, Router } from '../router.ts';

/** 10 MB of text, with room for what JSON adds to it. */
const SAVE_LIMIT = 32 * 1024 * 1024;
/** 20 MB of file is about 27 MB of base64, with room for the rest. */
const UPLOAD_LIMIT = 28 * 1024 * 1024;
/** A commit or discard names files and lines; many of them for a large change. */
const PICKS_LIMIT = 8 * 1024 * 1024;

/** What a GET may ask: only what reads. Saving and committing are their own requests. */
const READS = new Set(['status', 'log', 'commit', 'list', 'read', 'diff', 'files', 'branches', 'compare']);

const owner = { scope: 'owner' as const };
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const yes = (v: unknown): true | undefined => (v === true ? true : undefined);

/** A read, from the query: only the fields given, each as text (the hub checks them). */
function readAsk(r: Request): RepoAsk {
  const what = r.query('what');
  if (!what || !READS.has(what)) throw new HubError('Unknown request', what ? 405 : 400);
  const number = (name: string) => {
    const v = r.query(name);
    return v === undefined || v === '' ? undefined : Number(v);
  };
  const fields: Record<string, unknown> = {
    what, hash: r.query('hash'), dir: r.query('dir'), file: r.query('file'), rev: r.query('rev'), base: r.query('base'), head: r.query('head'),
    limit: number('limit'), skip: number('skip'),
    // The file is open in the page: the device says when it changes.
    watch: r.query('watch') === '1' || undefined,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as unknown as RepoAsk;
}

export function repoRoutes(router: Router): void {
  router.get('/api/repos', r => r.hub.repos.board(r.url.searchParams.has('fresh')));
  // The files with changes where the session works (for the overseer's: where the sessions it runs work).
  router.get('/api/sessions/:id/changes', r => r.hub.repos.sessionFiles(r.params[0]!, { guessed: r.query('guessed') === '1' }));
  router.get('/api/devices/:id/repo', r => r.hub.repos.ask(r.params[0]!, r.query('path'), readAsk(r)));

  const ask = (r: Request, body: Record<string, unknown>, what: RepoAsk) => r.hub.repos.ask(r.params[0]!, body.path, what);
  router.put('/api/devices/:id/repo/file', async r => {
    const b = await r.body(SAVE_LIMIT);
    return ask(r, b, { what: 'write', file: b.file as string, text: b.text as string, ...(text(b.version) ? { version: text(b.version) } : {}) });
  }, { ...owner, limit: SAVE_LIMIT });
  // A new folder ({ path, file, folder: true }) or file ({ path, file, data?, replace? }: data is any file's bytes, in base64).
  router.post('/api/devices/:id/repo/create', async r => {
    const b = await r.body(UPLOAD_LIMIT);
    return ask(r, b, {
      what: 'create', file: b.file as string,
      ...(yes(b.folder) ? { folder: true } : {}), ...(b.data !== undefined && b.data !== null ? { data: b.data as string } : {}), ...(yes(b.replace) ? { replace: true } : {}),
    });
  }, { ...owner, limit: UPLOAD_LIMIT });
  // What was chosen (whole files, or lines of one) is committed, or an AI CLI on the device writes the message for it.
  router.post('/api/devices/:id/repo/commit', async r => {
    const b = await r.body(PICKS_LIMIT);
    return ask(r, b, { what: 'newCommit', message: b.message as string, files: b.files as RepoPick[] });
  }, { ...owner, limit: PICKS_LIMIT });
  router.post('/api/devices/:id/repo/draft', async r => {
    const b = await r.body(PICKS_LIMIT);
    return ask(r, b, { what: 'draft', cli: b.cli as ProviderName, files: b.files as RepoPick[] });
  }, { ...owner, limit: PICKS_LIMIT });
  // Puts files ({ path, files: [{ path, from? }] }), or some lines of one ({ path, lines, diff }), back as they are in the last commit.
  router.post('/api/devices/:id/repo/discard', async r => {
    const b = await r.body(PICKS_LIMIT);
    return ask(r, b, { what: 'discard', files: b.files as RepoPick[] });
  }, { ...owner, limit: PICKS_LIMIT });
  // With the remote: fetch, pull (only ever forward) or push (never forced) the branch checked out there.
  for (const what of ['fetch', 'pull', 'push'] as const) {
    router.post(`/api/devices/:id/repo/${what}`, async r => ask(r, await r.body(), { what }), owner);
  }
  // Another branch ({ path, branch, track?, create?, leave? }); the changes left on the one checked out back, or thrown away.
  router.post('/api/devices/:id/repo/switch', async r => {
    const b = await r.body();
    return ask(r, b, {
      what: 'switch', branch: b.branch as string,
      ...(b.track !== undefined && b.track !== null ? { track: b.track as string } : {}), ...(yes(b.create) ? { create: true } : {}), ...(yes(b.leave) ? { leave: true } : {}),
    });
  }, owner);
  router.post('/api/devices/:id/repo/restore', async r => ask(r, await r.body(), { what: 'restore' }), owner);
  router.post('/api/devices/:id/repo/discard-left', async r => {
    const b = await r.body();
    return ask(r, b, { what: 'dropLeft', id: b.id as string });
  }, owner);
  // The owner trusts what a repository's own git config names for git to run ({ path, id }: the `untrusted.id` the list gave).
  router.post('/api/devices/:id/repo/trust', async r => {
    const b = await r.body();
    return ask(r, b, { what: 'trust', id: b.id as string });
  }, owner);
}
