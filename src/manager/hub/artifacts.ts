// The owner's claude.ai artifacts: the links sessions mention (found in what they write, kept with
// the session), and the owner's own list on claude.ai, read through Claude Code on the manager
// machine (ai/accountartifacts.ts) when the owner asks and now and then. The pages themselves stay
// on claude.ai; the dashboard only links to them.
import type { ArtifactList } from '../../shared/protocol/index.ts';
import type { AccountArtifact } from '../ai/accountartifacts.ts';
import { findArtifacts } from '../text/artifacts.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { StateParts } from './state.ts';

/** Reads the list; told the id of the Claude Code run it starts, so that run is not shown as a session. */
export type ArtifactLister = (onStart: (sessionId: string) => void) => Promise<AccountArtifact[]>;

/** Runs of ours remembered, to tell them from the owner's own sessions. */
const MAX_OWN_RUNS = 20;

export class Artifacts {
  private ctx: HubContext;
  private parts: StateParts;
  private lister?: ArtifactLister;
  private listing?: Promise<void>;
  private listError?: string;

  constructor(ctx: HubContext, parts: StateParts) {
    this.ctx = ctx;
    this.parts = parts;
    // Kept over a restart: the worker that saw it run says so again when it reconnects, for a while.
    for (const id of ctx.store.settings.json<unknown[]>('ownRuns', [])) if (typeof id === 'string') ctx.ownRuns.add(id);
  }

  /** Where the owner's list is read from. Without one it cannot be (set in main when Claude Code is here). */
  useLister(lister: ArtifactLister | undefined): void {
    this.lister = lister;
  }

  /** The artifact links in what a session just wrote: kept with it. Only messages that mention claude.ai are read. */
  onMessages(sessionId: string, afterSeq: number): void {
    let added = 0;
    for (const m of this.ctx.store.chat.messagesAfter(sessionId, afterSeq)) {
      if (m.text.includes('claude.ai/')) added += this.ctx.store.artifacts.add(sessionId, findArtifacts(m.text), m.timestamp ?? new Date().toISOString());
    }
    if (added) this.ctx.changes.part('artifacts');
  }

  list(): ArtifactList {
    const listedAt = this.ctx.store.settings.get('artifactsListedAt');
    return {
      artifacts: this.ctx.store.artifacts.list(), canList: !!this.lister,
      ...(listedAt ? { listedAt } : {}), ...(this.listError ? { listError: this.listError } : {}), ...(this.listing ? { listing: true } : {}),
    };
  }

  private noteOwnRun(id: string): void {
    this.ctx.ownRuns.add(id);
    if (this.ctx.ownRuns.size > MAX_OWN_RUNS) this.ctx.ownRuns.delete(this.ctx.ownRuns.values().next().value!);
    this.ctx.store.settings.set('ownRuns', JSON.stringify([...this.ctx.ownRuns]));
  }

  /** Reads the owner's list on claude.ai again; one read at a time. A failure is kept to show, not thrown. */
  async refresh(): Promise<ArtifactList> {
    const lister = this.lister;
    if (!lister) throw new HubError('The list on claude.ai cannot be read here: set artifactsFolder in manager.json to a folder Claude Code trusts on this machine.', 409);
    this.listing ??= (async () => {
      this.parts.artifactsListing = true;
      this.ctx.changes.part('artifactsListing');
      try {
        this.ctx.store.artifacts.setAccount(await lister(id => this.noteOwnRun(id)));
        this.ctx.store.settings.set('artifactsListedAt', new Date().toISOString());
        this.listError = undefined;
        this.ctx.changes.part('artifacts', 'artifactsListedAt');
      } catch (e) {
        this.listError = (e as Error).message;
      } finally {
        this.listing = undefined;
        this.parts.artifactsListing = false;
        this.ctx.changes.part('artifactsListing');
      }
    })();
    await this.listing;
    return this.list();
  }
}
