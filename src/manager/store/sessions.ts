// Devices, sessions and what the owner keeps about each session: its name, uploads folder, the
// skills it was given, the session that started it, prompts waiting for it, and the session list's
// groups and pins.
import type { DeviceInfo, QueuedPrompt, SessionGroup, SessionHead, SessionInfo } from '../../shared/protocol/index.ts';
import type { Db } from './db.ts';
import { textOf } from './db.ts';

/** The tables a session's rows are in, removed with it. */
const SESSION_TABLES = [
  'messages', 'steps', 'summaries', 'queue', 'task_sessions', 'session_skills', 'session_group_members',
  'pinned_sessions', 'session_names', 'session_uploads', 'session_origins', 'artifacts',
  'session_roles',
];

const parse = <T>(text: unknown): T | undefined => {
  if (typeof text !== 'string') return undefined;
  try { return JSON.parse(text) as T; } catch { return undefined; }
};

export class SessionStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  // ---- Devices ----------------------------------------------------------------------------

  devices(): { info: DeviceInfo; lastSeen?: string }[] {
    return this.db.all('SELECT info, last_seen FROM devices').flatMap(r => {
      const info = parse<DeviceInfo>(r.info);
      return info ? [{ info, lastSeen: textOf(r.last_seen) }] : [];
    });
  }

  saveDevice(info: DeviceInfo, lastSeen: string): void {
    this.db.run('INSERT INTO devices (id, info, last_seen) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET info = excluded.info, last_seen = excluded.last_seen',
      info.id, JSON.stringify(info), lastSeen);
  }

  touchDevice(id: string, lastSeen: string): void {
    this.db.run('UPDATE devices SET last_seen = ? WHERE id = ?', lastSeen, id);
  }

  // ---- Sessions ---------------------------------------------------------------------------

  sessions(): { info: SessionInfo; heads?: SessionHead }[] {
    return this.db.all('SELECT info, heads FROM sessions').flatMap(r => {
      const info = parse<SessionInfo>(r.info);
      return info ? [{ info, heads: parse<SessionHead>(r.heads) }] : [];
    });
  }

  /** Saves many sessions in one transaction (they are saved in batches, never one per change). */
  saveSessions(list: { info: SessionInfo; heads?: SessionHead }[]): void {
    if (!list.length) return;
    this.db.tx(() => {
      for (const { info, heads } of list) {
        this.db.run(`INSERT INTO sessions (id, device_id, info, heads) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET device_id = excluded.device_id, info = excluded.info, heads = excluded.heads`,
        info.id, info.deviceId, JSON.stringify(info), heads ? JSON.stringify(heads) : null);
      }
    });
  }

  deleteSession(id: string): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM sessions WHERE id = ?', id);
      for (const table of SESSION_TABLES) this.db.run(`DELETE FROM ${table} WHERE session_id = ?`, id);
      this.db.run('DELETE FROM access_tokens WHERE session_id = ?', id);
    });
  }

  // ---- Prompts waiting -------------------------------------------------------------------

  queued(): QueuedPrompt[] {
    return this.db.all('SELECT id, session_id, text, queued_at, waits_for, sent_by FROM queue ORDER BY queued_at, rowid').map(r => ({
      id: String(r.id), sessionId: String(r.session_id), text: String(r.text), queuedAt: String(r.queued_at),
      ...(r.waits_for ? { waitsFor: String(r.waits_for) } : {}), ...(r.sent_by ? { from: String(r.sent_by) } : {}),
    }));
  }

  enqueue(p: QueuedPrompt): void {
    this.db.run('INSERT INTO queue (id, session_id, text, queued_at, waits_for, sent_by) VALUES (?, ?, ?, ?, ?, ?)',
      p.id, p.sessionId, p.text, p.queuedAt, p.waitsFor ?? null, p.from ?? null);
  }

  /** A queued prompt is held now, until what it names is past. */
  setWaitsFor(id: string, waitsFor: string): void {
    this.db.run('UPDATE queue SET waits_for = ? WHERE id = ?', waitsFor, id);
  }

  dequeue(id: string): boolean {
    return this.db.run('DELETE FROM queue WHERE id = ?', id).changes > 0;
  }

  // ---- Removed while their device was away ------------------------------------------------

  forgotten(deviceId: string): string[] {
    return this.db.all('SELECT session_id FROM forgotten WHERE device_id = ?', deviceId).map(r => String(r.session_id));
  }

  addForgotten(sessionId: string, deviceId: string): void {
    this.db.run('INSERT OR IGNORE INTO forgotten (session_id, device_id) VALUES (?, ?)', sessionId, deviceId);
  }

  removeForgotten(sessionId: string): void {
    this.db.run('DELETE FROM forgotten WHERE session_id = ?', sessionId);
  }

  // ---- Per session: name, uploads folder, skills, origin -----------------------------------

  private map(sql: string): Map<string, string> {
    return new Map(this.db.all(sql).map(r => [String(r.k), String(r.v)]));
  }

  names(): Map<string, string> {
    return this.map('SELECT session_id AS k, name AS v FROM session_names');
  }

  setName(sessionId: string, name: string | undefined): void {
    if (!name) this.db.run('DELETE FROM session_names WHERE session_id = ?', sessionId);
    else this.db.run('INSERT INTO session_names (session_id, name) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET name = excluded.name', sessionId, name);
  }

  uploads(): Map<string, string> {
    return this.map('SELECT session_id AS k, folder AS v FROM session_uploads');
  }

  setUploads(sessionId: string, folder: string | undefined): void {
    if (!folder) this.db.run('DELETE FROM session_uploads WHERE session_id = ?', sessionId);
    else this.db.run('INSERT INTO session_uploads (session_id, folder) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET folder = excluded.folder', sessionId, folder);
  }

  /** The skills each session was given, in the order it got them. */
  skills(): Map<string, string[]> {
    const given = new Map<string, string[]>();
    for (const r of this.db.all('SELECT session_id, skill_id FROM session_skills ORDER BY rowid')) {
      const id = String(r.session_id);
      let list = given.get(id);
      if (!list) given.set(id, list = []);
      list.push(String(r.skill_id));
    }
    return given;
  }

  setSkills(sessionId: string, skills: string[]): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM session_skills WHERE session_id = ?', sessionId);
      for (const skill of skills) this.db.run('INSERT OR IGNORE INTO session_skills (session_id, skill_id) VALUES (?, ?)', sessionId, skill);
    });
  }

  origins(): Map<string, { from: string; how: 'told' | 'guessed' }> {
    return new Map(this.db.all('SELECT session_id, from_session, how FROM session_origins')
      .map(r => [String(r.session_id), { from: String(r.from_session), how: r.how === 'told' ? 'told' as const : 'guessed' as const }]));
  }

  setOrigin(sessionId: string, from: string, how: 'told' | 'guessed'): void {
    this.db.run(`INSERT INTO session_origins (session_id, from_session, how, at) VALUES (?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET from_session = excluded.from_session, how = excluded.how`, sessionId, from, how, new Date().toISOString());
  }

  // ---- The session list: groups and pins ----------------------------------------------------

  groups(): SessionGroup[] {
    const members = new Map<number, string[]>();
    for (const r of this.db.all('SELECT group_id, session_id FROM session_group_members ORDER BY rowid')) {
      const id = Number(r.group_id);
      let list = members.get(id);
      if (!list) members.set(id, list = []);
      list.push(String(r.session_id));
    }
    return this.db.all('SELECT id, name, parent_id FROM session_groups ORDER BY id').map(r => ({
      id: Number(r.id), name: String(r.name), ...(r.parent_id !== null && r.parent_id !== undefined ? { parentId: Number(r.parent_id) } : {}),
      sessionIds: members.get(Number(r.id)) ?? [],
    }));
  }

  addGroup(name: string, sessionIds: string[], parentId?: number): number {
    return this.db.tx(() => {
      const id = this.db.run('INSERT INTO session_groups (name, created_at, parent_id) VALUES (?, ?, ?)', name, new Date().toISOString(), parentId ?? null).lastId;
      for (const s of sessionIds) this.db.run('INSERT OR IGNORE INTO session_group_members (group_id, session_id) VALUES (?, ?)', id, s);
      return id;
    });
  }

  renameGroup(id: number, name: string): void {
    this.db.run('UPDATE session_groups SET name = ? WHERE id = ?', name, id);
  }

  moveGroup(id: number, parentId: number | undefined): void {
    this.db.run('UPDATE session_groups SET parent_id = ? WHERE id = ?', parentId ?? null, id);
  }

  /** The groups inside it move up to where it was; its sessions stay as they are. */
  deleteGroup(id: number): void {
    this.db.tx(() => {
      const parent = this.db.get('SELECT parent_id FROM session_groups WHERE id = ?', id)?.parent_id ?? null;
      this.db.run('UPDATE session_groups SET parent_id = ? WHERE parent_id = ?', parent as number | null, id);
      this.db.run('DELETE FROM session_group_members WHERE group_id = ?', id);
      this.db.run('DELETE FROM session_groups WHERE id = ?', id);
    });
  }

  /** Puts a session in exactly these groups; it keeps its place in the ones it was in already. */
  setGroupsOf(sessionId: string, groupIds: number[]): void {
    const keep = new Set(groupIds);
    this.db.tx(() => {
      for (const r of this.db.all('SELECT group_id FROM session_group_members WHERE session_id = ?', sessionId)) {
        if (!keep.has(Number(r.group_id))) this.db.run('DELETE FROM session_group_members WHERE group_id = ? AND session_id = ?', Number(r.group_id), sessionId);
      }
      for (const id of groupIds) this.db.run('INSERT OR IGNORE INTO session_group_members (group_id, session_id) VALUES (?, ?)', id, sessionId);
    });
  }

  pinned(): string[] {
    return this.db.all('SELECT session_id FROM pinned_sessions ORDER BY at, rowid').map(r => String(r.session_id));
  }

  setPinned(sessionId: string, pinned: boolean): void {
    if (!pinned) this.db.run('DELETE FROM pinned_sessions WHERE session_id = ?', sessionId);
    else this.db.run('INSERT OR IGNORE INTO pinned_sessions (session_id, at) VALUES (?, ?)', sessionId, new Date().toISOString());
  }
}
