// Fetch, pull and push, with the device's own git sign-in (a saved login, gh, an ssh key). Nothing
// waits for one that is missing: no password prompt and no sign-in window; it fails and says so. A
// pull only ever moves the branch forward and a push is never forced, so neither can lose work.
// Only the remotes and branches the repository already names are used, each checked to be a name
// and never an option; nothing from the request reaches git here but which of the three it is.
import type { RepoAnswer } from '../../shared/protocol/index.ts';
import { isGitRef } from '../../shared/protocol/index.ts';
import { headOf, notMidway } from './commit.ts';
import { repoInfo } from './discover.ts';
import type { RepoPlace } from './paths.ts';
import { NO_PROMPTS, plural, run } from './run.ts';

const SYNC_MS = 120_000;
/** A remote's name as git keeps it, and never an option. */
const REMOTE = /^\w[\w.-]{0,99}$/;

export type SyncKind = 'fetch' | 'pull' | 'push';

/** What git said when a fetch, pull or push failed, in words that say what to do about it. */
export function explainSync(what: SyncKind, said: string): string {
  const files = [...said.matchAll(/^\t(.+)$/gm)].map(m => m[1]!.trim()).slice(0, 8);
  if (/could not read (username|password)|terminal prompts disabled|authentication failed|permission denied \(publickey|invalid username or password|support for password authentication was removed/i.test(said)) {
    return `git on this device could not sign in to the remote. Set up its sign-in there (for GitHub: gh auth login, or a login git has saved), then try again. git said: ${said.split('\n')[0]}`;
  }
  if (/\[rejected\]|non-fast-forward|fetch first|updates were rejected/i.test(said)) return 'The remote has commits this copy does not have. Pull first, then push.';
  if (/not possible to fast-forward|diverging branches|have diverged/i.test(said)) {
    return 'This copy and the remote both have commits the other does not, so pulling needs a merge or a rebase. Ask a session to do that.';
  }
  if (/would be overwritten by (merge|checkout)/i.test(said)) {
    return `Pulling would overwrite uncommitted changes${files.length ? ` to ${files.join(', ')}` : ''}. Commit them first, or ask a session to set them aside.`;
  }
  if (/could not resolve host|unable to access|connection (timed out|refused)|network is unreachable|could not read from remote/i.test(said)) {
    return `The remote could not be reached from this device. git said: ${said.split('\n')[0]}`;
  }
  if (said === 'git took too long') return `The ${what} did not finish within ${SYNC_MS / 60_000} minutes; the remote may be slow or waiting for a sign-in.`;
  return said;
}

/** Fetches, pulls or pushes the branch checked out, and says what came of it with the branch as it is now. */
export async function sync(place: RepoPlace, what: SyncKind): Promise<RepoAnswer> {
  const { git: gitPath, repo, root } = place;
  const git = (args: string[]) => run(gitPath, repo, args, { env: NO_PROMPTS, timeoutMs: SYNC_MS, fullError: true, network: true });
  const before = await repoInfo(gitPath, root, repo);
  if (before.error) throw new Error(before.error);
  const remotes = (await run(gitPath, repo, ['remote'])).toString('utf8').split('\n').map(r => r.trim()).filter(r => REMOTE.test(r));
  if (!remotes.length) throw new Error(`This repository has no remote to ${what === 'push' ? 'push to' : `${what} from`}.`);
  const branch = before.branch;
  if (what !== 'fetch' && !branch) throw new Error(`No branch is checked out here, so there is nothing to ${what}.`);
  if (branch && !isGitRef(branch)) throw new Error(`"${branch}" is not a branch name this can ${what}; ask a session to do it.`);
  const head = await headOf(place);
  let said = '';
  try {
    if (what === 'fetch') {
      // Every remote: the one the branch follows need not be called origin.
      await git(['fetch', '--all', '--prune', '--quiet', '--no-recurse-submodules']);
    } else if (what === 'pull') {
      if (!before.upstream) throw new Error(`${branch} is not on the remote yet, so there is nothing to pull. Push it first.`);
      await notMidway(place);
      await git(['pull', '--ff-only', '--no-rebase', '--quiet', '--no-recurse-submodules']);
    } else if (before.upstream) {
      // Where the branch is set to go, by name: whatever the device's push.default says.
      const config = (key: string) => run(gitPath, repo, ['config', '--get', key]).then(out => out.toString('utf8').trim(), () => '');
      const [remote, merge] = await Promise.all([config(`branch.${branch}.remote`), config(`branch.${branch}.merge`)]);
      const target = merge.startsWith('refs/heads/') && isGitRef(merge.slice('refs/heads/'.length)) ? merge : '';
      if (!REMOTE.test(remote) || !target) throw new Error(`Where ${branch} is pushed to is not set up in a way this can follow; ask a session to push it.`);
      // No count against the branch it follows: that branch is not on the remote (yet, or any more), and the push makes it.
      if (before.ahead === 0) said = `Nothing to push: ${before.upstream} has every commit here already.`;
      else {
        await git(['push', '--quiet', '--no-force-with-lease', '--recurse-submodules=no', remote, `HEAD:${target}`]);
        if (before.ahead === undefined) said = `Published ${branch} to ${before.upstream}.`;
      }
    } else {
      // Not on the remote yet: published to origin (or the only remote), and followed from then on.
      const remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : undefined;
      if (!remote) throw new Error(`This repository has several remotes and none is called origin; ask a session to publish ${branch}.`);
      await git(['push', '--quiet', '--recurse-submodules=no', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`]);
      said = `Published ${branch} to ${remote}; it follows ${remote}/${branch} from now on.`;
    }
  } catch (e) {
    throw new Error(explainSync(what, (e as Error).message));
  }
  const { changes: _changes, ...info } = await repoInfo(gitPath, root, repo);
  if (!said && what === 'fetch') {
    said = !info.upstream ? 'Fetched.' : info.behind
      ? `Fetched: ${info.upstream} has ${plural(info.behind, 'commit')} this copy does not have yet. Pull to bring ${info.behind === 1 ? 'it' : 'them'} here.`
      : `Fetched: nothing new on ${info.upstream}.`;
  } else if (!said && what === 'pull') {
    const after = await headOf(place);
    const count = head && after && head !== after
      ? Number((await run(gitPath, repo, ['rev-list', '--count', `${head}..${after}`])).toString('utf8').trim()) : 0;
    said = count ? `Pulled ${plural(count, 'commit')} from ${info.upstream}.` : `Already up to date with ${info.upstream}.`;
  } else if (!said) {
    said = `Pushed ${plural(before.ahead ?? 0, 'commit')} to ${info.upstream ?? 'the remote'}.`;
  }
  return { info, said };
}
