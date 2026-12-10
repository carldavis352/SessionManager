// The manager's AI as the hub offers it: which model is behind it, summaries, questions and skill
// drafts. Everything it says is data for the owner to read; nothing it says is run. Every call to the
// model is counted against who made it (a token, the owner, or the manager's own background work),
// so a loop in a tool cannot run up the owner's plan or leave the owner without the AI.
import type { AssistantInfo, SessionSummary } from '../../shared/protocol/index.ts';
import { Ask, MAX_QUESTION_CHARS } from '../ai/ask.ts';
import type { Assistant, AssistantBackend } from '../ai/assistant.ts';
import { assistantInfo } from '../ai/assistant.ts';
import { draftRole, draftSkill } from '../ai/drafts.ts';
import { DEFAULT_LIMITS, LimitError, Limiter, SYSTEM } from '../ai/limits.ts';
import type { Limits, Who } from '../ai/limits.ts';
import { SummaryService } from '../ai/summaries.ts';
import type { SummaryEvent, SummaryOptions } from '../ai/summaries.ts';
import type { World } from '../ai/world.ts';
import { MAX_SKILL_CHARS } from '../text/skilltext.ts';
import { MAX_ROLE_DESCRIPTION, MAX_ROLE_INSTRUCTIONS, MAX_ROLE_NAME, isTerminal, skillClis } from '../../shared/protocol/index.ts';
import type { SkillCli } from '../../shared/protocol/index.ts';
import type { Dashboards } from './dashboards.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, words } from './errors.ts';
import type { StateParts } from './state.ts';

/** The least time between two updates of one session's summary asked for by hand. */
const MANUAL_GAP_MS = 10_000;

export class AI {
  readonly summaries: SummaryService;
  private ctx: HubContext;
  private parts: StateParts;
  private dashboards: Dashboards;
  private ask: Ask;
  private assistant: Assistant = { available: false, reason: 'The manager\'s AI is not set up.' };
  /** Counts every call to the model, by who made it. */
  readonly limiter = new Limiter(DEFAULT_LIMITS);
  private auto: boolean;
  private prune: boolean;
  private lastManual = new Map<string, number>();

  constructor(ctx: HubContext, parts: StateParts, dashboards: Dashboards) {
    this.ctx = ctx;
    this.parts = parts;
    this.dashboards = dashboards;
    const world = this.world();
    // Off until the owner turns them on: a model is not used behind their back.
    this.auto = ctx.store.settings.get('aiAutoSummaries') === '1';
    this.prune = ctx.store.settings.get('aiPruneSummarized') === '1';
    this.summaries = new SummaryService(ctx.store, world, this.limiter, (id, event) => this.summaryChanged(id, event));
    this.ask = new Ask(ctx.store, world, this.summaries);
    dashboards.summaryFor = id => this.summaries.get(id) ?? null;
    parts.assistant = assistantInfo(this.assistant);
    ctx.onDrop.push(id => { this.summaries.forget(id); for (const key of this.lastManual.keys()) if (key.startsWith(`${id}|`)) this.lastManual.delete(key); });
    ctx.onEnded.push(s => this.summaries.noteEnded(s.id));
    this.summaries.configure({ auto: this.auto, prune: this.prune });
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
  use(assistant: Assistant, options?: SummaryOptions, limits?: Limits): void {
    this.assistant = assistant;
    this.summaries.use(assistant.available ? assistant.backend : undefined);
    if (options) this.summaries.configure(options);
    if (limits) this.limiter.limits = limits;
    this.parts.assistant = this.info();
    this.ctx.changes.part('assistant');
  }

  info(): AssistantInfo {
    return { ...assistantInfo(this.assistant), autoSummaries: this.auto, pruneSummarized: this.prune };
  }

  /** The owner's choices: summaries made on their own, and older messages replaced by the summary that covers them. */
  setFlags(body: unknown): AssistantInfo {
    const f = fields(body);
    for (const key of ['autoSummaries', 'pruneSummarized']) if (f[key] !== undefined && typeof f[key] !== 'boolean') throw new HubError(`${key} is true or false`);
    if (typeof f.autoSummaries === 'boolean') {
      this.auto = f.autoSummaries;
      this.ctx.store.settings.set('aiAutoSummaries', this.auto ? '1' : undefined);
    }
    if (typeof f.pruneSummarized === 'boolean') {
      this.prune = f.pruneSummarized;
      this.ctx.store.settings.set('aiPruneSummarized', this.prune ? '1' : undefined);
    }
    this.summaries.configure({ auto: this.auto, prune: this.prune });
    this.parts.assistant = this.info();
    this.ctx.changes.part('assistant');
    return this.parts.assistant;
  }

  /** The model for the manager's own background work, each call counted against it. */
  background(): AssistantBackend | undefined {
    const backend = this.current();
    if (!backend) return undefined;
    return {
      name: backend.name, get model() { return backend.model; },
      complete: async request => {
        const done = this.limiter.enter(SYSTEM);
        try { return await backend.complete(request); } finally { done(); }
      },
    };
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

  /** A failure of the model is a bad gateway (502), a budget used up is 429; neither is a crash. */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof HubError) throw e;
      throw new HubError((e as Error).message, e instanceof LimitError ? 429 : 502);
    }
  }

  /** One use of the model for `who`: counted, and held to their budget. */
  async call<T>(who: Who, work: (backend: AssistantBackend) => Promise<T>): Promise<T> {
    const backend = this.backend();
    return this.guard(async () => {
      const done = this.limiter.enter(who);
      try { return await work(backend); } finally { done(); }
    });
  }

  // ---- Summaries ------------------------------------------------------------------------

  summary(sessionId: string): SessionSummary | null {
    this.ctx.session(sessionId);
    return this.summaries.get(sessionId) ?? null;
  }

  /** Folds the session's new messages into its summary now (not more than every few seconds for one session). */
  async updateSummary(who: Who, sessionId: string): Promise<SessionSummary | null> {
    this.ctx.session(sessionId);
    this.backend();
    const now = Date.now();
    // Held to a gap for each who asks: one token cannot keep the owner from updating a summary.
    const asked = `${sessionId}|${who.key}`;
    if (now - (this.lastManual.get(asked) ?? 0) < MANUAL_GAP_MS) throw new HubError('The summary was updated a moment ago: wait a few seconds.', 429);
    this.lastManual.set(asked, now);
    // Each chunk it sends to the model is counted against `who` (summaries.ts).
    return (await this.guard(() => this.summaries.update(sessionId, who))) ?? null;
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

  async askSession(who: Who, sessionId: string, body: unknown): Promise<{ answer: string }> {
    this.ctx.session(sessionId);
    const question = this.question(fields(body).question);
    return this.call(who, async backend => ({ answer: await this.ask.session(backend, sessionId, question) }));
  }

  async askAll(who: Who, body: unknown): Promise<{ answer: string }> {
    const question = this.question(fields(body).question);
    return this.call(who, async backend => ({ answer: await this.ask.all(backend, question) }));
  }

  /** The AI writes (or improves) a skill's instructions from what it is for. Nothing is saved. */
  async draftSkill(who: Who, body: unknown): Promise<{ body: string }> {
    const f = fields(body);
    const name = words(f.name, 'A name', 80, false);
    const description = words(f.description, 'The description', 1_000, false);
    const text = words(f.body, 'The instructions', MAX_SKILL_CHARS, false);
    const cli = skillClis.includes(f.cli as SkillCli) ? f.cli as SkillCli : undefined;
    if (f.cli !== undefined && f.cli !== null && !cli) throw new HubError(`cli is one of ${skillClis.join(', ')}`);
    if (!description && !text) throw new HubError('Say what the skill is for first');
    return this.call(who, backend => draftSkill(backend, { name, description, body: text, cli }));
  }

  /** The AI writes (or improves) a role's instructions from its name and what it is for. Nothing is saved. */
  async draftRole(who: Who, body: unknown): Promise<{ instructions: string }> {
    const f = fields(body);
    const name = words(f.name, 'A name', MAX_ROLE_NAME, false);
    const description = words(f.description, 'The description', MAX_ROLE_DESCRIPTION, false);
    const instructions = words(f.instructions, 'The instructions', MAX_ROLE_INSTRUCTIONS, false);
    if (!name && !description && !instructions) throw new HubError('Give the role a name or say what it is for first');
    return this.call(who, backend => draftRole(backend, { name, description, instructions }));
  }
}
