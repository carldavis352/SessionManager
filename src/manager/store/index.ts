// The manager's persistence, one part per concern over one database.
import { ChatStore } from './chat.ts';
import { Db } from './db.ts';
import { ArtifactStore, AuditStore, SettingsStore, SkillStore, TokenStore } from './misc.ts';
import { RoleStore } from './roles.ts';
import { SessionStore } from './sessions.ts';
import { WorkStore } from './work.ts';

export type { StoredMessage, StoredStep, StoredSummary } from './chat.ts';
export type { FoundArtifact } from './misc.ts';

export class Store {
  readonly db: Db;
  readonly sessions: SessionStore;
  readonly chat: ChatStore;
  readonly work: WorkStore;
  readonly settings: SettingsStore;
  readonly tokens: TokenStore;
  readonly skills: SkillStore;
  readonly artifacts: ArtifactStore;
  readonly audit: AuditStore;
  readonly roles: RoleStore;

  /** `:memory:` for tests. */
  constructor(path: string) {
    this.db = new Db(path);
    this.sessions = new SessionStore(this.db);
    this.chat = new ChatStore(this.db);
    this.work = new WorkStore(this.db);
    this.settings = new SettingsStore(this.db);
    this.tokens = new TokenStore(this.db);
    this.skills = new SkillStore(this.db);
    this.artifacts = new ArtifactStore(this.db);
    this.audit = new AuditStore(this.db);
    this.roles = new RoleStore(this.db);
  }

  close(): void {
    this.db.close();
  }
}
