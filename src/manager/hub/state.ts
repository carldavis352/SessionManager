// The state pages hold, built part by part: a patch builds only the parts that changed, and a
// session only when it changed. The whole of it is built only for a page that has none yet.
import type {
  AccessToken, AssistantInfo, DashboardState, DeviceView, ModelChoice, PendingDevice, ProviderName, PublishedVersions, ReaderStatus, SessionInfo, TailnetDevice,
} from '../../shared/protocol/index.ts';
import type { Part } from './changes.ts';
import type { HubContext } from './context.ts';

/** Counted at most this often: it reads the database's size. */
const STORAGE_MS = 30_000;

export class StateParts {
  private ctx: HubContext;
  tailnet: TailnetDevice[] = [];
  assistant: AssistantInfo = { available: false, reason: 'The manager\'s AI is not set up.' };
  published?: PublishedVersions;
  artifactsListing = false;
  /** Computers waiting to be approved (enrollment.ts). */
  pendingDevices: () => PendingDevice[] = () => [];
  private storageCache?: { at: number; value: NonNullable<DashboardState['storage']> };

  constructor(ctx: HubContext) {
    this.ctx = ctx;
  }

  /**
   * A session as pages see it: with whether it waits for a key, whether it has the session tools
   * (and what they reach, when less than everything), and its role.
   */
  sessionView(s: SessionInfo, tools: Map<string, AccessToken> = this.ctx.tokens.toolsBySession()): SessionInfo {
    const asking = this.ctx.asking.get(s.id) ?? (this.ctx.waitingForScreen.has(s.id) ? 'its screen to be shown (prompts wait for it)' : undefined);
    const token = tools.get(s.id);
    const role = this.ctx.roles.get(s.id);
    if (!asking && !token && !role) return s;
    return {
      ...s, ...(asking ? { asking } : {}), ...(token ? { tools: true } : {}), ...(token?.access ? { toolAccess: token.access } : {}), ...(role ? { role } : {}),
    };
  }

  /** The owner's folder for each device's pictures and files, where one is chosen. */
  deviceUploads(): Record<string, string> {
    return this.ctx.store.settings.json<Record<string, string>>('uploadFolders', {});
  }

  modelDefaults(): Partial<Record<ProviderName, ModelChoice>> {
    const saved = this.ctx.store.settings.json<unknown>('models', {});
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as Partial<Record<ProviderName, ModelChoice>> : {};
  }

  readers(): { agy?: { map?: unknown; status?: ReaderStatus } } {
    return this.ctx.store.settings.json('readers', {});
  }

  private devices(): DeviceView[] {
    const uploads = this.deviceUploads();
    const remote = this.ctx.remote.devices();
    return [...this.ctx.devices.values()].map(d => ({
      ...d.info, connected: this.ctx.online(d.info.id), ...(d.lastSeen ? { lastSeen: d.lastSeen } : {}),
      ...(uploads[d.info.id] ? { uploadsTo: uploads[d.info.id] } : {}),
      ...(remote.has(d.info.id) ? { remoteByDefault: true } : {}),
    }));
  }

  private storage(): NonNullable<DashboardState['storage']> {
    if (!this.storageCache || Date.now() - this.storageCache.at > STORAGE_MS) {
      this.storageCache = { at: Date.now(), value: this.ctx.store.chat.usage() };
    }
    return this.storageCache.value;
  }

  private origins(): Record<string, { from: string; guessed?: boolean }> {
    const out: Record<string, { from: string; guessed?: boolean }> = {};
    for (const [id, o] of this.ctx.store.sessions.origins()) {
      if (this.ctx.sessions.has(id)) out[id] = { from: o.from, ...(o.how === 'guessed' ? { guessed: true } : {}) };
    }
    return out;
  }

  /** One part of the state; undefined when it has nothing to say (the page drops it). */
  part(name: Part): unknown {
    const settings = this.ctx.store.settings;
    switch (name) {
      case 'devices': return this.devices();
      case 'tailnet': return this.tailnet;
      case 'queued': return this.ctx.store.sessions.queued();
      case 'assistant': return this.assistant;
      case 'overseer': return this.ctx.overseer;
      case 'models': return this.modelDefaults();
      case 'storage': return this.storage();
      case 'artifacts': return this.ctx.store.artifacts.count();
      case 'artifactsListedAt': return settings.get('artifactsListedAt');
      case 'artifactsListing': return this.artifactsListing || undefined;
      case 'groups': return this.ctx.store.sessions.groups();
      case 'pinned': return this.ctx.store.sessions.pinned();
      case 'origins': return this.origins();
      case 'readers': { const agy = this.readers().agy?.status; return agy ? { agy } : undefined; }
      case 'published': return this.published;
      case 'pendingDevices': { const p = this.pendingDevices(); return p.length ? p : undefined; }
    }
  }

  static readonly PARTS: Part[] = [
    'devices', 'tailnet', 'queued', 'assistant', 'overseer', 'models', 'storage', 'artifacts', 'artifactsListedAt',
    'artifactsListing', 'groups', 'pinned', 'origins', 'readers', 'published', 'pendingDevices',
  ];

  full(): DashboardState {
    const tools = this.ctx.tokens.toolsBySession();
    const state: Record<string, unknown> = { sessions: [...this.ctx.sessions.values()].map(s => this.sessionView(s, tools)) };
    for (const p of StateParts.PARTS) {
      const v = this.part(p);
      if (v !== undefined) state[p] = v;
    }
    return state as unknown as DashboardState;
  }
}
