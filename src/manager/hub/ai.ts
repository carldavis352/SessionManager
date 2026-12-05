// The manager's AI as the hub offers it: which model is behind it, summaries, questions and skill
// drafts. Everything it says is data for the owner to read; nothing it says is run. Each use that
// spends the model is rate limited, so a loop in a tool cannot run up the owner's plan.
import type { AssistantInfo, SessionSummary } from '../../shared/protocol/index.ts';
import { Ask, MAX_QUESTION_CHARS } from '../ai/ask.ts';
import type { Assistant, AssistantBackend } from '../ai/assistant.ts';
import { assistantInfo } from '../ai/assistant.ts';
import { draftSkill } from '../ai/drafts.ts';
import { SummaryService } from '../ai/summaries.ts';
import type { SummaryEvent, SummaryOptions } from '../ai/summaries.ts';
import type { World } from '../ai/world.ts';
import { MAX_SKILL_CHARS } from '../text/skilltext.ts';
import { isTerminal, skillClis } from '../../shared/protocol/index.ts';
import type { SkillCli } from '../../shared/protocol/index.ts';
import type { Dashboards } from './dashboards.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, words } from './errors.ts';
import type { StateParts } from './state.ts';

/** Uses of the model for the owner or a tool (questions, drafts, suggestions) in a minute, and at once. */
const CALLS_PER_MINUTE = 30;
const CALLS_AT_ONCE = 3;
/** The least time between two updates of one session's summary asked for by hand. */
const MANUAL_GAP_MS = 10_000;

export class AI {
  readonly summaries: SummaryService;
  private ctx: HubContext;
  private parts: StateParts;
  private dashboards: Dashboards;
  private ask: Ask;
  private assistant: Assistant = { available: false, reason: 'The manager\'s AI is not set up.' };
  private recent: number[] = [];
  private active = 0;
  private lastManual = new Map<string, number>();

  constructor(ctx: HubContext, parts: StateParts, dashboards: Dashboards) {
    this.ctx = ctx;
    this.parts = parts;
    this.dashboards = dashboards;
    const world = this.world();
    this.summaries = new SummaryService(ctx.store, world, (id, event) => this.summaryChanged(id, event));
    this.ask = new Ask(ctx.store, world, this.summaries);
    dashboards.summaryFor = id => this.summaries.get(id) ?? null;
    parts.assistant = assistantInfo(this.assistant);
    ctx.onDrop.push(id => { this.summaries.forget(id); this.lastManual.delete(id); });
    ctx.onEnded.push(s => this.summaries.noteEnded(s.id));
  }

  /** A small view of the manager for the AI parts (they do not reach into the hub). */
  private world(): World {
    const ctx = this.ctx;
    const device = (id: string) => {
      const d = ctx.devices.get(id);
      return d ? { id, name: d.info.name, platform: d.info.platform, connected: ctx.online(id), ...(d.lastSeen ? { lastSeen: d.lastSeen } : {}), clis: d.info.clis.map(c => c.provider) } : undefined;
    };
    return {
      // A terminal has no conversation to ask about.
      sessions: () => [...ctx.sessions.values()].filter(s => !isTerminal(s.provider)),
      session: id => ctx.sessions.get(id),
      devices: () => [...ctx.devices.keys()].map(id => device(id)!),
      device,
      queued: () => ctx.store.sessions.queued().length,
    };
  }

  /** Puts a model behind the AI (or none), and tells the pages. */
  use(assistant: Assistant, options?: SummaryOptions): void {
    this.assistant = assistant;
    this.summaries.use(assistant.available ? assistant.backend : undefined);
    if (options) this.summaries.configure(options);
    this.parts.assistant = this.info();
    this.ctx.changes.part('assistant');
  }

  info(): AssistantInfo {
    return assistantInfo(this.assistant);
  }

  /** The model, if there is one (background work that can do without it). */
  current(): AssistantBackend | undefined {
    return this.assistant.available ? this.assistant.backend : undefined;
  }

  /** The model, or why there is none (503: the manager cannot do this without one). */
  backend(): AssistantBackend {
    if (!this.assistant.available) throw new HubError(this.assistant.reason, 503);
    return this.assistant.backend;
  }

  /** A use of the model for the owner or a tool: rate limited, and a failure is a bad gateway (502), not a crash. */
  async call<T>(work: (backend: AssistantBackend) => Promise<T>): Promise<T> {
    const backend = this.backend();
    const now = Date.now();
    this.recent = this.recent.filter(t => now - t < 60_000);
    if (this.recent.length >= CALLS_PER_MINUTE) throw new HubError('The AI has been asked a lot in the last minute: wait a little and try again.', 429);
    if (this.active >= CALLS_AT_ONCE) throw new HubError('The AI is busy with other requests: try again in a moment.', 429);
    this.recent.push(now);
    this.active++;
    try {
      return await work(backend);
    } catch (e) {
      throw e instanceof HubError ? e : new HubError((e as Error).message, 502);
    } finally {
      this.active--;
    }
  }

  // ---- Summaries ------------------------------------------------------------------------

  summary(sessionId: string): SessionSummary | null {
    this.ctx.session(sessionId);
    return this.summaries.get(sessionId) ?? null;
  }

  /** Folds the session's new messages into its summary now (not more than every few seconds for one session). */
  async updateSummary(sessionId: string): Promise<SessionSummary | null> {
    this.ctx.session(sessionId);
    this.backend();
    const now = Date.now();
    if (now - (this.lastManual.get(sessionId) ?? 0) < MANUAL_GAP_MS) throw new HubError('The summary was updated a moment ago: wait a few seconds.', 429);
    this.lastManual.set(sessionId, now);
    return (await this.call(() => this.summaries.update(sessionId))) ?? null;
  }

  private summaryChanged(sessionId: string, event: SummaryEvent): void {
    this.ctx.changes.part('storage');
    this.dashboards.toViewers(sessionId, { type: 'summary', sessionId, ...event });
  }

  // ---- Questions and drafts -------------------------------------------------------------

  private question(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) throw new HubError('Question is empty');
    if (value.length > MAX_QUESTION_CHARS) throw new HubError('Question is too long');
    return value.trim();
  }

  async askSession(sessionId: string, body: unknown): Promise<{ answer: string }> {
    this.ctx.session(sessionId);
    const question = this.question(fields(body).question);
    return this.call(async backend => ({ answer: await this.ask.session(backend, sessionId, question) }));
  }

  async askAll(body: unknown): Promise<{ answer: string }> {
    const question = this.question(fields(body).question);
    return this.call(async backend => ({ answer: await this.ask.all(backend, question) }));
  }

  /** The AI writes (or improves) a skill's instructions from what it is for. Nothing is saved. */
  async draftSkill(body: unknown): Promise<{ body: string }> {
    const f = fields(body);
    const name = words(f.name, 'A name', 80, false);
    const description = words(f.description, 'The description', 1_000, false);
    const text = words(f.body, 'The instructions', MAX_SKILL_CHARS, false);
    const cli = skillClis.includes(f.cli as SkillCli) ? f.cli as SkillCli : undefined;
    if (f.cli !== undefined && f.cli !== null && !cli) throw new HubError(`cli is one of ${skillClis.join(', ')}`);
    if (!description && !text) throw new HubError('Say what the skill is for first');
    return this.call(backend => draftSkill(backend, { name, description, body: text, cli }));
  }
}
