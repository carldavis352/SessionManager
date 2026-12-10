// Settings, access tokens' listings, skills, and claude.ai artifacts the sessions mentioned.
import type { AccessToken, AccessTokenKind, ArtifactLink, Skill, SkillFiles, ToolAccess } from '../../shared/protocol/index.ts';
import { checkToolAccess } from '../../shared/protocol/index.ts';
import type { Db } from './db.ts';

/**
 * A session's tools' access as kept (JSON), or undefined for NULL (everything). Anything that does
 * not read as access reaches nothing: a damaged row never widens what a token reaches.
 */
export function storedAccess(text: unknown): ToolAccess | undefined {
  if (text === null || text === undefined) return undefined;
  try {
    return checkToolAccess(JSON.parse(String(text)));
  } catch {
    return { areas: [] };
  }
}

export class SettingsStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(key: string): string | undefined {
    const v = this.db.get('SELECT value FROM settings WHERE key = ?', key)?.value;
    return v === undefined ? undefined : String(v);
  }

  /** A setting read as JSON; `fallback` when it is missing or not JSON. */
  json<T>(key: string, fallback: T): T {
    const text = this.get(key);
    if (text === undefined) return fallback;
    try { return JSON.parse(text) as T; } catch { return fallback; }
  }

  /** Undefined takes it back to what the app has by default. */
  set(key: string, value: string | undefined): void {
    if (value === undefined) this.db.run('DELETE FROM settings WHERE key = ?', key);
    else this.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }
}

export class TokenStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  list(): AccessToken[] {
    return this.db.all('SELECT * FROM access_tokens').map(r => ({
      id: String(r.id), kind: String(r.kind) as AccessTokenKind, name: String(r.name), createdAt: String(r.created_at),
      ...(r.expires_at ? { expiresAt: String(r.expires_at) } : {}), ...(r.last_used_at ? { lastUsedAt: String(r.last_used_at) } : {}),
      ...(r.session_id ? { sessionId: String(r.session_id) } : {}), ...(r.device_id ? { deviceId: String(r.device_id) } : {}),
      ...(r.access !== null && r.access !== undefined ? { access: storedAccess(r.access) } : {}),
    }));
  }

  add(t: AccessToken): void {
    this.db.run('INSERT INTO access_tokens (id, kind, name, created_at, expires_at, last_used_at, device_id, session_id, access) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      t.id, t.kind, t.name, t.createdAt, t.expiresAt ?? null, t.lastUsedAt ?? null, t.deviceId ?? null, t.sessionId ?? null, t.access ? JSON.stringify(t.access) : null);
  }

  /** What a session's token reaches; undefined: everything. */
  setAccess(id: string, access: ToolAccess | undefined): void {
    this.db.run('UPDATE access_tokens SET access = ? WHERE id = ?', access ? JSON.stringify(access) : null, id);
  }

  remove(id: string): void {
    this.db.run('DELETE FROM access_tokens WHERE id = ?', id);
  }

  setExpiry(id: string, at: string): void {
    this.db.run('UPDATE access_tokens SET expires_at = ? WHERE id = ?', at, id);
  }

  touch(id: string, at: string): void {
    this.db.run('UPDATE access_tokens SET last_used_at = ? WHERE id = ?', at, id);
  }
}

/** Who changed what through an AI app's or a session's token: the newest thousand changes. */
export class AuditStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  note(actor: string, method: string, path: string): void {
    const id = this.db.run('INSERT INTO audit (at, actor, method, path) VALUES (?, ?, ?, ?)', new Date().toISOString(), actor.slice(0, 80), method, path.slice(0, 300)).lastId;
    if (id % 100 === 0) this.db.run('DELETE FROM audit WHERE id <= ?', id - 1000);
  }

  list(limit = 200): { at: string; actor: string; method: string; path: string }[] {
    return this.db.all('SELECT at, actor, method, path FROM audit ORDER BY id DESC LIMIT ?', limit)
      .map(r => ({ at: String(r.at), actor: String(r.actor), method: String(r.method), path: String(r.path) }));
  }
}

export class SkillStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  list(): Skill[] {
    return this.db.all('SELECT * FROM skills ORDER BY name COLLATE NOCASE, created_at').map(r => {
      let versions: Skill['versions'];
      try { versions = r.versions ? JSON.parse(String(r.versions)) : undefined; } catch { versions = undefined; }
      let files: SkillFiles | undefined;
      try { files = r.files ? JSON.parse(String(r.files)) : undefined; } catch { files = undefined; }
      return {
        id: String(r.id), name: String(r.name), description: String(r.description), body: String(r.body),
        createdAt: String(r.created_at), updatedAt: String(r.updated_at), ...(versions && Object.keys(versions).length ? { versions } : {}),
        ...(r.created_by ? { createdBy: String(r.created_by) } : {}),
        ...(files?.paths?.length ? { files } : {}),
      };
    });
  }

  get(id: string): Skill | undefined {
    return this.list().find(s => s.id === id);
  }

  /** files: its files' contents, replacing those it had (null: it has none now); absent: as they were. */
  save(s: Skill, files?: Map<string, Buffer> | null): void {
    const versions = s.versions && Object.keys(s.versions).length ? JSON.stringify(s.versions) : null;
    this.db.tx(() => {
      this.db.run(`INSERT INTO skills (id, name, description, body, created_at, updated_at, versions, created_by, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, body = excluded.body,
        updated_at = excluded.updated_at, versions = excluded.versions, created_by = excluded.created_by, files = excluded.files`,
      s.id, s.name, s.description, s.body, s.createdAt, s.updatedAt, versions, s.createdBy ?? null, s.files ? JSON.stringify(s.files) : null);
      if (files === undefined) return;
      this.db.run('DELETE FROM skill_files WHERE skill_id = ?', s.id);
      for (const [path, data] of files ?? []) this.db.run('INSERT INTO skill_files (skill_id, path, data) VALUES (?, ?, ?)', s.id, path, data);
    });
  }

  /** A skill's files' contents, by path. */
  files(id: string): Map<string, Buffer> {
    return new Map(this.db.all('SELECT path, data FROM skill_files WHERE skill_id = ? ORDER BY path', id)
      .map(r => [String(r.path), Buffer.from(r.data as Uint8Array)]));
  }

  /** Off every task and session it was given to (what a session was told stays told). */
  delete(id: string): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM task_skills WHERE skill_id = ?', id);
      this.db.run('DELETE FROM session_skills WHERE skill_id = ?', id);
      this.db.run('DELETE FROM skill_files WHERE skill_id = ?', id);
      this.db.run('DELETE FROM skills WHERE id = ?', id);
    });
  }
}

export interface FoundArtifact {
  url: string;
  label?: string;
  context?: string;
}

export class ArtifactStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** Notes the artifacts a session mentioned; its first mention of each is kept. Returns how many were new to it. */
  add(sessionId: string, found: FoundArtifact[], at: string): number {
    if (!found.length) return 0;
    return this.db.tx(() => found.reduce((n, a) => n + this.db.run('INSERT OR IGNORE INTO artifacts (url, session_id, at, label, context) VALUES (?, ?, ?, ?, ?)',
      a.url, sessionId, at, a.label ?? null, a.context ?? null).changes, 0));
  }

  /** The owner's list and the ones sessions mentioned, each once with its mentions, newest first. */
  list(): ArtifactLink[] {
    const byUrl = new Map<string, ArtifactLink>();
    for (const r of this.db.all('SELECT * FROM account_artifacts ORDER BY rowid')) {
      byUrl.set(String(r.url), {
        url: String(r.url), title: String(r.title), owner: r.owner === 'shared' ? 'shared' : 'mine', ...(r.updated ? { updated: String(r.updated) } : {}), mentions: [],
      });
    }
    for (const r of this.db.all('SELECT * FROM artifacts ORDER BY at, rowid')) {
      const url = String(r.url);
      let known = byUrl.get(url);
      if (!known) byUrl.set(url, known = { url, mentions: [] });
      known.mentions.push({ sessionId: String(r.session_id), at: String(r.at) });
      if (!known.label && r.label) known.label = String(r.label);
      if (!known.context && r.context) known.context = String(r.context);
    }
    const when = (a: ArtifactLink) => [a.updated ?? '', a.mentions.at(-1)?.at ?? ''].sort().at(-1)!;
    return [...byUrl.values()].sort((a, b) => when(b).localeCompare(when(a)));
  }

  count(): number {
    return this.db.number('SELECT COUNT(*) FROM (SELECT url FROM artifacts UNION SELECT url FROM account_artifacts)');
  }

  setAccount(list: { url: string; title: string; owner: string; updated?: string }[]): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM account_artifacts');
      for (const a of list) this.db.run('INSERT OR IGNORE INTO account_artifacts (url, title, owner, updated) VALUES (?, ?, ?, ?)', a.url, a.title, a.owner, a.updated ?? null);
    });
  }
}
