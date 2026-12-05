// What changed since the pages were last told: the sessions changed or gone, and the other parts
// of the state. The pages get only these (patches); the whole state is built only for a page that
// has none yet. Activity alone waits longer, so a busy session costs a patch a second at most.
import type { DashboardState } from '../../shared/protocol/index.ts';

export type Part = Exclude<keyof DashboardState, 'sessions'>;

export class Changes {
  readonly sessions = new Set<string>();
  readonly removed = new Set<string>();
  readonly parts = new Set<Part>();
  /** Companies, projects or tasks changed. */
  work = false;
  /** Called when something changed; `soon` is false for activity alone. */
  onChange: (soon: boolean) => void = () => {};
  /** Told when companies, projects or tasks changed. */
  readonly onWork: (() => void)[] = [];

  session(id: string): void {
    this.removed.delete(id);
    this.sessions.add(id);
    this.onChange(true);
  }

  activity(id: string): void {
    this.sessions.add(id);
    this.onChange(false);
  }

  removedSession(id: string): void {
    this.sessions.delete(id);
    this.removed.add(id);
    this.onChange(true);
  }

  part(...parts: Part[]): void {
    for (const p of parts) this.parts.add(p);
    this.onChange(true);
  }

  workChanged(): void {
    this.work = true;
    this.onChange(true);
    for (const listener of this.onWork) listener();
  }

  /** Takes what changed, leaving nothing. */
  take(): { sessions: string[]; removed: string[]; parts: Part[]; work: boolean } {
    const taken = { sessions: [...this.sessions], removed: [...this.removed], parts: [...this.parts], work: this.work };
    this.sessions.clear();
    this.removed.clear();
    this.parts.clear();
    this.work = false;
    return taken;
  }

  get empty(): boolean {
    return !this.sessions.size && !this.removed.size && !this.parts.size && !this.work;
  }
}
