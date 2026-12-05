// The email commits are made with, by company (text/commitemails.ts), put where it belongs: into
// the own git config of each copy of a company's repositories, wherever git would not use it
// already, on every device whose app can. Looked at whenever a device's repositories are listed
// (the Repos view, a session starting, a device connecting) and when which repositories want
// which email changes. The manager notes where it set one, so it only ever takes back its own.
import type { RepoInfo } from '../../shared/protocol/index.ts';
import { GIT_EMAIL } from '../../shared/protocol/index.ts';
import type { FolderEmail, SetEmail } from '../text/commitemails.ts';
import { emailStep, emailsFor, wantedEmails, wantedKey } from '../text/commitemails.ts';
import { repoKey } from '../text/repos.ts';
import type { HubContext } from './context.ts';
import type { Dashboards } from './dashboards.ts';
import type { Devices } from './devices.ts';

/** Where the notes of what was set are kept: by device, then by repository path. */
const SETTING = 'repo-emails';
/** How long after a device connects its repositories are looked at (it is busy settling first). */
const AFTER_HELLO_MS = 10_000;

type Notes = Record<string, Record<string, SetEmail>>;

export class CommitEmails {
  private ctx: HubContext;
  private devices: Devices;
  private dashboards: Dashboards;
  /** A device being worked through, with the list that came meanwhile (null: none yet). */
  private busy = new Map<string, RepoInfo[] | null>();
  /** Each device's repositories as last listed. */
  private seen = new Map<string, RepoInfo[]>();
  private lastWanted: string;
  private timer?: ReturnType<typeof setTimeout>;
  /** Settles when the work going on now is done (tests). */
  idle: Promise<void> = Promise.resolve();

  constructor(ctx: HubContext, devices: Devices, dashboards: Dashboards) {
    this.ctx = ctx;
    this.devices = devices;
    this.dashboards = dashboards;
    this.lastWanted = wantedKey(wantedEmails(ctx.store.work.companies()));
    devices.onListed.push((deviceId, repos) => this.listed(deviceId, repos));
  }

  private notes(): Notes {
    return this.ctx.store.settings.json<Notes>(SETTING, {});
  }

  private note(deviceId: string, path: string, set: SetEmail | null): void {
    const notes = this.notes();
    const mine = notes[deviceId] ?? {};
    // Set again: what the repository had before the first time is what it goes back to, never replaced.
    const was = mine[path];
    if (set) mine[path] = { email: set.email, before: was ? (was.before ?? null) : set.before, ...(set.own ? { own: true } : {}) };
    else delete mine[path];
    if (Object.keys(mine).length) notes[deviceId] = mine;
    else delete notes[deviceId];
    this.ctx.store.settings.set(SETTING, Object.keys(notes).length ? JSON.stringify(notes) : undefined);
  }

  private canSet(deviceId: string): boolean {
    const device = this.ctx.device(deviceId);
    return !!device?.repos && !!device.commitEmail && this.ctx.online(deviceId);
  }

  /** A device's repositories were listed: each is set (or put back) as its company wants, one device at a time. */
  listed(deviceId: string, repos: RepoInfo[]): void {
    this.seen.set(deviceId, repos);
    if (!this.canSet(deviceId)) return;
    if (this.busy.has(deviceId)) {
      this.busy.set(deviceId, repos);
      return;
    }
    this.busy.set(deviceId, null);
    const run = (async () => {
      try {
        for (let next: RepoInfo[] | null = repos; next; next = this.busy.get(deviceId) ?? null) {
          this.busy.set(deviceId, null);
          await this.apply(deviceId, next);
        }
      } finally {
        this.busy.delete(deviceId);
      }
    })();
    this.idle = Promise.all([this.idle, run]).then(() => {}, () => {});
  }

  private async apply(deviceId: string, repos: RepoInfo[]): Promise<void> {
    const wanted = wantedEmails(this.ctx.store.work.companies());
    const set = this.notes()[deviceId] ?? {};
    if (!wanted.size && !Object.keys(set).length) return;
    let changed = false;
    for (const repo of repos) {
      const email = wanted.get(repoKey(repo, deviceId))?.email;
      const step = emailStep(repo, email, set[repo.path]);
      if (step.forget) this.note(deviceId, repo.path, null);
      if (step.keep) this.note(deviceId, repo.path, { ...step.keep, before: null });
      if (step.keep && step.keep.own !== !!set[repo.path]?.own) changed = true;
      if (!step.ask || !this.canSet(deviceId)) continue;
      try {
        const answer = (await this.ctx.ask(deviceId, { type: 'repo', path: repo.path, ask: step.ask })).repo;
        if (answer?.email !== repo.email) changed = true;
        // The list kept says so now, so it is not asked again.
        if (answer?.email) repo.email = answer.email;
        else delete repo.email;
        if (email && answer?.emailSet) this.note(deviceId, repo.path, { email, before: this.before(answer.emailBefore, set[repo.path], email, deviceId) });
        else if (!email) this.note(deviceId, repo.path, null);
      } catch (e) {
        console.error(`Could not set the commit email in a repository on ${this.ctx.device(deviceId)?.name ?? deviceId}: ${(e as Error).message}`);
      }
    }
    if (changed) {
      this.devices.forgetRepos(deviceId);
      // Pages showing which copies commit with it see it now.
      this.dashboards.toAll({ type: 'reposChanged', deviceId });
    }
  }

  /**
   * What a repository had before the manager first set an email, as its device said: none when it
   * is the manager's own (one it set earlier, or the company's), or not an email git could be given
   * back (an old worker wrote over it all the same; it is said in the log).
   */
  private before(said: string | undefined, noted: SetEmail | undefined, email: string, deviceId: string): string | null {
    if (!said || said === email || said === noted?.email) return null;
    if (!GIT_EMAIL.test(said)) {
      console.error(`A repository on ${this.ctx.device(deviceId)?.name ?? deviceId} had an own email that cannot be put back later.`);
      return null;
    }
    return said;
  }

  /** Whether the owner gave a repository an email of its own over its company's (left as it is). */
  isOwn(deviceId: string, path: string): boolean {
    return !!this.notes()[deviceId]?.[path]?.own;
  }

  /** Every device's repositories are listed again (which sets them): soon, and once for several changes. */
  private relistSoon(only?: string): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      for (const device of this.ctx.devices.values()) {
        const id = device.info.id;
        if ((!only || id === only) && this.canSet(id)) this.devices.repos(id, true).catch(() => {});
      }
    }, 1_000);
    this.timer.unref?.();
  }

  /** The companies changed: looked at again where which repositories want which email changed. */
  workChanged(): void {
    const now = wantedKey(wantedEmails(this.ctx.store.work.companies()));
    if (now === this.lastWanted) return;
    this.lastWanted = now;
    this.relistSoon();
  }

  /** A device connected: once it has settled, its repositories are looked at, if any company wants an email or one is to be taken back. */
  hello(deviceId: string): void {
    if (!this.ctx.device(deviceId)?.commitEmail) return;
    const timer = setTimeout(() => {
      if (!this.canSet(deviceId)) return;
      if (wantedEmails(this.ctx.store.work.companies()).size || this.notes()[deviceId]) this.devices.repos(deviceId, true).catch(() => {});
    }, AFTER_HELLO_MS);
    timer.unref?.();
  }

  /** The emails to commit with in these folders of a device, from its repositories as listed now (or last, within a few seconds). */
  async at(deviceId: string, folders: string[]): Promise<FolderEmail[]> {
    const wanted = wantedEmails(this.ctx.store.work.companies());
    if (!wanted.size) return [];
    let repos = this.seen.get(deviceId);
    if (this.ctx.online(deviceId) && this.ctx.device(deviceId)?.repos) {
      // Also sets the email in a repository new there since.
      const listed = this.devices.repos(deviceId).catch(() => undefined);
      if (!repos) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        repos = await Promise.race([listed, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 3_000); })]);
        clearTimeout(timer);
      }
    }
    return emailsFor(folders, repos ?? [], deviceId, wanted);
  }

  close(): void {
    clearTimeout(this.timer);
  }
}
