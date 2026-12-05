// The email commits are made with, by company: which repositories want which, what to ask a device
// for one of its repositories, and what a session working in them is told. Pure: the hub keeps
// what it set (hub/commitemails.ts) and asks the devices.
import type { Company, RepoAsk, RepoInfo } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/index.ts';
import { repoKey } from './repos.ts';

export interface WantedEmail {
  email: string;
  company: string;
}

/** The commit email for each repository (by key): its company's. One in two companies gets the first one's (by name) that has one. */
export function wantedEmails(companies: readonly Company[]): Map<string, WantedEmail> {
  const wanted = new Map<string, WantedEmail>();
  const byName = [...companies].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  for (const c of byName) {
    if (!c.commitEmail) continue;
    for (const key of c.repos) if (!wanted.has(key)) wanted.set(key, { email: c.commitEmail, company: c.name });
  }
  return wanted;
}

/**
 * What the manager set in one repository: the email, and the repository's own email before the
 * manager first set one (null: it had none), which is what it goes back to. `own`: the owner has
 * given it another email since, which is left as it is.
 */
export interface SetEmail {
  email: string;
  before: string | null;
  own?: boolean;
}

/** What to do for one repository as it was listed (emailStep). */
export interface EmailStep {
  /** Ask its device this. */
  ask?: RepoAsk;
  /** The note of what was set is out of date (someone changed it since, with no company email wanted): dropped. */
  forget?: boolean;
  /** The note stands, with this email and `own` as given (its `before` is kept). */
  keep?: { email: string; own: boolean };
}

/**
 * What to ask a device for one of its repositories, as it was listed. With a company email wanted:
 * set it where commits are not made with it, unless the owner has given the repository an email of
 * its own since the manager set one (neither the manager's nor what it had before), which is left as
 * it is. With none wanted any more: put back what it had, where it still has the manager's.
 */
export function emailStep(repo: RepoInfo, wanted: string | undefined, set: SetEmail | undefined): EmailStep {
  if (repo.error || repo.untrusted) return {};
  if (wanted) {
    if (repo.email === wanted) return set && (set.email !== wanted || set.own) ? { keep: { email: wanted, own: false } } : {};
    if (set && repo.email !== set.email && repo.email !== (set.before ?? undefined)) return set.own ? {} : { keep: { email: set.email, own: true } };
    return { ask: { what: 'commitEmail', email: wanted } };
  }
  if (!set) return {};
  if (repo.email !== set.email) return { forget: true };
  return { ask: { what: 'commitEmail', email: null, was: set.email, ...(set.before ? { back: set.before } : {}) } };
}

/** The repository a folder is in (or is), from a device's list. */
export function repoOf(folder: string, repos: readonly RepoInfo[]): RepoInfo | undefined {
  const at = normPath(folder);
  return repos.filter(r => at === normPath(r.path) || at.startsWith(`${normPath(r.path)}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

export interface FolderEmail {
  name: string;
  path: string;
  email: string;
}

/** The commit emails for the folders a session works in, one per repository. */
export function emailsFor(folders: readonly string[], repos: readonly RepoInfo[], deviceId: string, wanted: Map<string, WantedEmail>): FolderEmail[] {
  const found = new Map<string, FolderEmail>();
  for (const folder of folders) {
    const repo = folder ? repoOf(folder, repos) : undefined;
    const email = repo && wanted.get(repoKey(repo, deviceId))?.email;
    if (repo && email) found.set(repo.path, { name: repo.name, path: repo.path, email });
  }
  return [...found.values()];
}

const HEADING = '## Commit email';

/** What a session is told about the email to commit with, after what it is asked to do; '' when nothing applies. */
export function commitEmailSection(list: readonly FolderEmail[]): string {
  if (!list.length) return '';
  const emails = [...new Set(list.map(r => r.email))];
  const where = list.map(r => `${r.name} (${r.path})`).join(', ');
  const which = emails.length === 1
    ? `Make every commit in ${where} as ${emails[0]}.`
    : `Make the commits in each repository with its own email: ${list.map(r => `${r.name}: ${r.email}`).join('; ')}.`;
  return `${HEADING}\n${which} The owner set this for the company the work is for, and it is in git's settings there ` +
    '(`git config user.email`). Before your first commit, check that it says so in the repository, and set it with ' +
    '`git config user.email <that email>` if it does not. Never commit with another email or author, and do not change it.';
}

/** A session's prompt with the commit email added, unless it has it already (as work moved on from a session that had it). */
export function withCommitEmail(prompt: string | undefined, list: readonly FolderEmail[]): string | undefined {
  const section = commitEmailSection(list);
  if (!section || !prompt?.trim() || prompt.includes(HEADING)) return prompt;
  return `${prompt.trimEnd()}\n\n${section}`;
}

/** A signature of what every repository wants, to tell when it changed. */
export const wantedKey = (wanted: Map<string, WantedEmail>): string => JSON.stringify([...wanted].map(([k, v]) => [k, v.email]).sort());
