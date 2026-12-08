// Roles (the owner's standing instructions for how a session works, with the skills and the
// session tools that work needs) and which session was given which.
import type { Role } from '../../shared/protocol/index.ts';
import type { Db } from './db.ts';
import { storedAccess } from './misc.ts';

function skillIds(text: unknown): string[] {
  try {
    const ids: unknown = JSON.parse(String(text));
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export class RoleStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  list(): Role[] {
    return this.db.all('SELECT * FROM roles ORDER BY name COLLATE NOCASE, created_at').map(r => {
      const tools = storedAccess(r.tools);
      return {
        id: String(r.id), name: String(r.name), description: String(r.description), instructions: String(r.instructions),
        ...(tools ? { tools } : {}), skills: skillIds(r.skills), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
      };
    });
  }

  get(id: string): Role | undefined {
    return this.list().find(r => r.id === id);
  }

  save(r: Role): void {
    this.db.run(`INSERT INTO roles (id, name, description, instructions, tools, skills, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, instructions = excluded.instructions,
      tools = excluded.tools, skills = excluded.skills, updated_at = excluded.updated_at`,
    r.id, r.name, r.description, r.instructions, r.tools ? JSON.stringify(r.tools) : null, JSON.stringify(r.skills), r.createdAt, r.updatedAt);
  }

  /** Off every session it was given to too (what a session was told stays told). */
  delete(id: string): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM session_roles WHERE role_id = ?', id);
      this.db.run('DELETE FROM roles WHERE id = ?', id);
    });
  }

  /** The role each session has, by session. */
  sessionRoles(): Map<string, string> {
    return new Map(this.db.all('SELECT session_id, role_id FROM session_roles').map(r => [String(r.session_id), String(r.role_id)]));
  }

  setSessionRole(sessionId: string, roleId: string | undefined): void {
    if (!roleId) this.db.run('DELETE FROM session_roles WHERE session_id = ?', sessionId);
    else {
      this.db.run(`INSERT INTO session_roles (session_id, role_id, given_at) VALUES (?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET role_id = excluded.role_id, given_at = excluded.given_at`, sessionId, roleId, new Date().toISOString());
    }
  }
}
