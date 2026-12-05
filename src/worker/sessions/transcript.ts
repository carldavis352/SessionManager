// Finding and following a session's conversation in its CLI's own files. Looking for it backs off
// (a CLI may take a while to write it, and every look reads folders); following it reads only what
// was added, a bounded amount per poll, and polls never overlap.
import type { ProviderName } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import { JsonlTail, confined, noteRan, promptTitle } from '../../shared/transcripts/index.ts';
import type { Batch, Tail } from '../../shared/transcripts/index.ts';
import type { Provider } from '../cli/types.ts';
import { localPath } from '../files/roots.ts';
import type { ChatUpdate } from './chatlog.ts';
import { MAX_HISTORY } from './chatlog.ts';
import type { Live } from './live.ts';

export interface FollowOptions {
  providers: Record<ProviderName, Provider>;
  home: string;
  /** Every session, to tell which conversations are taken. */
  sessions: () => Iterable<Live>;
  /** A change of the conversation to send. */
  messages: (live: Live, update: ChatUpdate) => void;
  /** The session's info changed; `save`: worth keeping on disk. */
  changed: (live: Live, save: boolean) => void;
  /** First look for a new conversation after this; then less often, up to findMaxMs. */
  findMs?: number;
  findMaxMs?: number;
  /** How often a followed conversation is read for what was added. */
  pollMs?: number;
}

/** A tail for a conversation: the CLI's own reader, or a file of JSON lines confined to its folder. */
export function tailFor(provider: Provider, home: string, path: string, providerSessionId?: string, crumb?: string, root = provider.transcriptRoot(home)): Tail {
  localPath(path, 'Conversation');
  return provider.tail && providerSessionId
    ? provider.tail({ path, providerSessionId, crumb }, home)
    : new JsonlTail(path, provider.parse, { validate: () => confined(root, path).then(() => undefined) });
}

export class TranscriptFollower {
  private options: FollowOptions;

  constructor(options: FollowOptions) {
    this.options = options;
  }

  /** Looks for a running session's conversation until it is found, then follows it. */
  watch(live: Live): void {
    live.stopWatch?.();
    if (isTerminal(live.info.provider)) return;
    const launchedAt = Date.now();
    const pollMs = this.options.pollMs ?? 1_000;
    let delay = this.options.findMs ?? 1_000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = (ms: number) => {
      if (stopped) return;
      timer = setTimeout(() => void step(), ms);
      timer.unref?.();
    };
    const step = async () => {
      if (live.tail) {
        const more = await this.poll(live);
        return next(more ? 0 : pollMs);
      }
      const found = await this.find(live, launchedAt).catch(() => false);
      if (found) return next(0);
      delay = Math.min(Math.round(delay * 1.5), this.options.findMaxMs ?? 5_000);
      next(delay);
    };
    // Sessions started together do not all look at once.
    next(Math.round(delay * (0.5 + Math.random() / 2)));
    live.stopWatch = () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  private async find(live: Live, since: number): Promise<boolean> {
    const provider = this.options.providers[live.info.provider];
    const others = [...this.options.sessions()].filter(l => l !== live);
    const match = await provider.findTranscript({
      home: this.options.home,
      cwd: live.info.cwd,
      providerSessionId: live.info.providerSessionId,
      since,
      claimed: new Set(others.flatMap(l => (l.info.transcriptPath ? [l.info.transcriptPath] : []))),
      claimedIds: new Set(others.flatMap(l => (l.info.providerSessionId ? [l.info.providerSessionId] : []))),
      pid: live.info.pid,
      output: live.out.recent(200_000),
    });
    if (!match || live.tail) return false;
    live.info.providerSessionId = match.providerSessionId;
    return this.open(live, match.path, true, match.crumb);
  }

  /** Starts following the conversation at `path`. Returns false when it cannot be read (yet). */
  async open(live: Live, path: string, announce: boolean, crumb?: string): Promise<boolean> {
    const provider = this.options.providers[live.info.provider];
    let tail: Tail;
    let first: Batch;
    try {
      tail = tailFor(provider, this.options.home, path, live.info.providerSessionId, crumb);
      first = await tail.poll(MAX_HISTORY);
    } catch {
      return false; // moved or unreadable: the terminal still works
    }
    live.tail = tail;
    live.info.transcriptPath = path;
    const update = live.log.open(first);
    const titled = this.title(live);
    const ran = noteRan(live.info, first.ran);
    if (announce || ran || titled) this.options.changed(live, true);
    // After the announcement: the manager ignores messages for a session it has not heard of.
    this.options.messages(live, update);
    // What is left of a long conversation's catching up comes with the next polls.
    return true;
  }

  /** Reads what was added to a followed conversation. Returns whether there is more to read already. */
  poll(live: Live): Promise<boolean> {
    if (live.polling) return live.polling.then(() => false);
    let more = false;
    const run = this.read(live).then(m => { more = m; }, () => {});
    live.polling = run.finally(() => { live.polling = undefined; });
    return live.polling.then(() => more);
  }

  private async read(live: Live): Promise<boolean> {
    const tail = live.tail;
    if (!tail) return false;
    const batch = await tail.poll();
    if (live.tail !== tail) return false;
    let changed = false;
    // The CLI moved the session on to another conversation (Hermes does when it compresses a long one).
    if (tail.providerSessionId && tail.providerSessionId !== live.info.providerSessionId) {
      live.info.providerSessionId = tail.providerSessionId;
      changed = true;
    }
    if (noteRan(live.info, batch.ran)) changed = true;
    const update = live.log.add(batch);
    if (update && this.title(live)) changed = true;
    if (changed) this.options.changed(live, true);
    if (update) this.options.messages(live, update);
    return !!batch.more;
  }

  /** Titles a session from its first readable prompt. Returns whether that changed it. */
  private title(live: Live): boolean {
    if (live.info.title) return false;
    for (const m of live.log.history) {
      if (m.role !== 'user') continue;
      const title = promptTitle(m.text);
      if (title) {
        live.info.title = title;
        return true;
      }
    }
    return false;
  }
}
