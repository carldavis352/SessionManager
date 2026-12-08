// The manager's core, independent of HTTP: devices and sessions, the workers and the pages, and
// the owner's work. Each concern is a part of its own; this puts them together.
import type { BrowserMessage, DashboardState, OverseerInfo, WorkerMessage } from '../../shared/protocol/index.ts';
import { PairingCodes } from '../auth/pairing.ts';
import { Password } from '../auth/password.ts';
import { Tokens } from '../auth/tokens.ts';
import type { Store } from '../store/index.ts';
import { AI } from './ai.ts';
import { Artifacts } from './artifacts.ts';
import { Asking } from './asking.ts';
import { Chat } from './chat.ts';
import { CommitEmails } from './commitemails.ts';
import { HubContext } from './context.ts';
import { Dashboards } from './dashboards.ts';
import { Devices } from './devices.ts';
import { Enrollment } from './enrollment.ts';
import { Filing } from './filing.ts';
import { Groups } from './groups.ts';
import { Models } from './models.ts';
import { Move } from './move.ts';
import { Prompts } from './prompts.ts';
import { Readers } from './readers.ts';
import { Repos } from './repos.ts';
import { Roles } from './roles.ts';
import { Sessions } from './sessions.ts';
import { Skills } from './skills.ts';
import { StateParts } from './state.ts';
import { Tasks } from './tasks.ts';
import { TaskRuns } from './taskruns.ts';
import { TaskWatch } from './taskwatch.ts';
import { SessionTools } from './tools.ts';
import type { BrowserLink, HubOptions, WorkerLink } from './types.ts';
import { Uploads } from './uploads.ts';
import { Workers } from './workers.ts';

export { HubError } from './errors.ts';
export type { BrowserLink, Caller, HubOptions, WorkerLink } from './types.ts';
export { BY_DASHBOARD, OWNER } from './types.ts';

export class Hub {
  readonly ctx: HubContext;
  readonly tokens: Tokens;
  readonly password: Password;
  readonly parts: StateParts;
  readonly dashboards: Dashboards;
  readonly ai: AI;
  readonly filing: Filing;
  readonly asking: Asking;
  readonly prompts: Prompts;
  readonly workers: Workers;
  readonly enrollment: Enrollment;
  /** Codes the owner made for a new computer to join with. */
  readonly pairing = new PairingCodes();
  readonly models: Models;
  readonly skills: Skills;
  readonly tasks: Tasks;
  readonly taskWatch: TaskWatch;
  readonly taskRuns: TaskRuns;
  readonly sessions: Sessions;
  readonly groups: Groups;
  readonly uploads: Uploads;
  readonly devices: Devices;
  readonly move: Move;
  readonly repos: Repos;
  readonly commitEmails: CommitEmails;
  readonly tools: SessionTools;
  readonly roles: Roles;
  readonly chat: Chat;
  readonly artifacts: Artifacts;
  readonly readers: Readers;
  private timer?: ReturnType<typeof setInterval>;

  constructor(store: Store, options: HubOptions = {}) {
    this.tokens = new Tokens(store.tokens, store.settings);
    this.password = new Password(store.settings, Date.now, options.passwordDelayMs);
    const ctx = this.ctx = new HubContext(store, this.tokens, options);
    // A session's tools' token whose session is gone (removed while the manager was down) is taken back.
    for (const t of this.tokens.list()) if (t.kind === 'session' && (!t.sessionId || !ctx.sessions.has(t.sessionId))) this.tokens.revoke(t.id);
    this.parts = new StateParts(ctx);
    this.dashboards = new Dashboards(ctx, this.parts);
    this.tokens.onRevoke.push(id => this.dashboards.closeGrant(id));
    this.ai = new AI(ctx, this.parts, this.dashboards);
    this.asking = new Asking(ctx);
    this.prompts = new Prompts(ctx, this.asking);
    this.enrollment = new Enrollment(ctx);
    this.parts.pendingDevices = () => this.enrollment.pending();
    this.workers = new Workers(ctx, this.dashboards, this.asking, this.prompts, this.enrollment);
    this.models = new Models(ctx, this.parts);
    this.skills = new Skills(ctx, this.prompts, this.asking);
    this.tasks = new Tasks(ctx, this.skills);
    this.filing = new Filing(ctx, this.ai, this.tasks);
    this.taskWatch = new TaskWatch(ctx, this.tasks, this.prompts, this.asking);
    this.sessions = new Sessions(ctx, this.prompts, this.models, this.skills, this.tasks);
    this.taskRuns = new TaskRuns(ctx, { tasks: this.tasks, prompts: this.prompts, sessions: this.sessions, skills: this.skills, asking: this.asking });
    this.groups = new Groups(ctx, this.sessions);
    this.uploads = new Uploads(ctx, this.parts, this.asking);
    this.devices = new Devices(ctx, this.parts, this.uploads);
    this.move = new Move(ctx, this.sessions, this.groups, this.devices);
    this.repos = new Repos(ctx, this.devices, this.dashboards);
    this.filing.board = fresh => this.repos.board(fresh);
    this.commitEmails = new CommitEmails(ctx, this.devices, this.dashboards);
    this.sessions.emailsAt = (deviceId, folders) => this.commitEmails.at(deviceId, folders);
    this.repos.ownEmail = (deviceId, path) => this.commitEmails.isOwn(deviceId, path);
    ctx.changes.onWork.push(() => this.commitEmails.workChanged());
    this.tools = new SessionTools(ctx, this.sessions);
    this.roles = new Roles(ctx, { prompts: this.prompts, asking: this.asking, skills: this.skills, sessions: this.sessions, tools: this.tools });
    this.skills.onDelete.push(id => this.roles.skillDeleted(id));
    this.tasks.onCompanyDelete.push(id => this.roles.companyDeleted(id));
    this.chat = new Chat(ctx);
    this.artifacts = new Artifacts(ctx, this.parts);
    this.readers = new Readers(ctx, this.parts, this.ai);

    this.dashboards.work = () => this.tasks.board();
    this.asking.onAnswered = id => this.prompts.release(id);
    this.dashboards.onTyped.push(id => this.asking.typed(id));
    this.workers.onMessages.push((id, before) => this.taskWatch.onMessages(id, before), (id, before) => this.artifacts.onMessages(id, before),
      (id, _before, added) => this.ai.summaries.noteMessages(id, added));
    this.workers.onHello.push((deviceId, link) => {
      // Its sessions' tools tokens before any session is started again there, and how to read agy.
      this.tools.send(deviceId);
      this.readers.sendMaps(link);
      this.commitEmails.hello(deviceId);
    });
    this.workers.onGone.push(id => this.taskWatch.deviceGone(id));
    this.workers.onReaderTrouble = (id, sample) => this.readers.trouble(id, sample);

    const every = options.checkEveryMs ?? 5_000;
    if (every > 0) {
      this.timer = setInterval(() => this.tick(), every);
      this.timer.unref?.();
    }
  }

  /** The periodic look: held prompts that can go now, and task sessions that went quiet. */
  tick(now = Date.now()): void {
    try {
      this.prompts.release();
      this.prompts.watchScreens(now);
      this.taskWatch.check(now);
    } catch (e) {
      console.error('The periodic look at sessions failed', e);
    }
  }

  useOverseer(overseer: OverseerInfo | undefined): void {
    this.ctx.overseer = overseer;
    this.ctx.changes.part('overseer');
  }

  state(): DashboardState {
    return this.parts.full();
  }

  workerMessage(link: WorkerLink, message: WorkerMessage): void {
    this.workers.message(link, message);
  }

  workerClosed(link: WorkerLink): void {
    this.workers.closed(link);
  }

  addBrowser(link: BrowserLink): void {
    this.dashboards.add(link);
  }

  browserMessage(link: BrowserLink, message: BrowserMessage): void {
    this.dashboards.message(link, message);
  }

  removeBrowser(link: BrowserLink): void {
    this.dashboards.remove(link);
  }

  /** Sends what changed now rather than in a moment (tests, shutdown). */
  flush(): void {
    this.dashboards.broadcast();
  }

  close(): void {
    clearInterval(this.timer);
    this.ai.summaries.stop();
    this.commitEmails.close();
    this.asking.close();
    this.dashboards.close();
    this.workers.close();
    this.enrollment.close();
    this.ctx.close();
  }
}
