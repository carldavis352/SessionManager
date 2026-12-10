// The database's schema, as numbered migrations: each runs once, in order, and the database
// remembers how far it got (PRAGMA user_version). Never change one that has shipped: add another.

export const MIGRATIONS: string[] = [
  // 1: everything the manager keeps.
  `
  CREATE TABLE devices (id TEXT PRIMARY KEY, info TEXT NOT NULL, last_seen TEXT);
  -- heads: how far the manager has a session's streams from its worker (SessionHead), for resend after a reconnect.
  CREATE TABLE sessions (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, info TEXT NOT NULL, heads TEXT);
  CREATE INDEX sessions_device ON sessions (device_id);

  CREATE TABLE messages (
    session_id TEXT NOT NULL, seq INTEGER NOT NULL, key TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL,
    timestamp TEXT, record_id TEXT,
    PRIMARY KEY (session_id, seq), UNIQUE (session_id, key));
  CREATE TABLE steps (
    session_id TEXT NOT NULL, id TEXT NOT NULL, after_seq INTEGER NOT NULL, tool TEXT, kind TEXT, title TEXT, input TEXT, output TEXT,
    done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, added INTEGER, removed INTEGER, timestamp TEXT,
    PRIMARY KEY (session_id, id));
  CREATE INDEX steps_order ON steps (session_id, after_seq);
  CREATE TABLE summaries (
    session_id TEXT PRIMARY KEY, text TEXT NOT NULL, through_seq INTEGER NOT NULL, covered INTEGER NOT NULL,
    pruned_through TEXT, updated_at TEXT NOT NULL, model TEXT);

  CREATE TABLE queue (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL, queued_at TEXT NOT NULL, waits_for TEXT, sent_by TEXT);
  CREATE INDEX queue_session ON queue (session_id);
  CREATE TABLE forgotten (session_id TEXT PRIMARY KEY, device_id TEXT NOT NULL);
  CREATE INDEX forgotten_device ON forgotten (device_id);

  CREATE TABLE session_names (session_id TEXT PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE session_uploads (session_id TEXT PRIMARY KEY, folder TEXT NOT NULL);
  CREATE TABLE session_skills (session_id TEXT NOT NULL, skill_id TEXT NOT NULL, PRIMARY KEY (session_id, skill_id));
  CREATE INDEX session_skills_skill ON session_skills (skill_id);
  CREATE TABLE session_origins (session_id TEXT PRIMARY KEY, from_session TEXT NOT NULL, how TEXT NOT NULL, at TEXT NOT NULL);
  CREATE TABLE session_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL, parent_id INTEGER);
  CREATE TABLE session_group_members (group_id INTEGER NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY (group_id, session_id));
  CREATE INDEX group_members_session ON session_group_members (session_id);
  CREATE TABLE pinned_sessions (session_id TEXT PRIMARY KEY, at TEXT NOT NULL);

  CREATE TABLE companies (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, commit_email TEXT);
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
  CREATE INDEX projects_company ON projects (company_id);
  CREATE TABLE company_repos (company_id TEXT NOT NULL, repo TEXT NOT NULL, PRIMARY KEY (company_id, repo));
  CREATE TABLE project_repos (project_id TEXT NOT NULL, repo TEXT NOT NULL, PRIMARY KEY (project_id, repo));
  -- AUTOINCREMENT: a task's number is never handed out again after it is deleted.
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, company_id TEXT NOT NULL, project_id TEXT, title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    created_by TEXT NOT NULL, keep_going INTEGER NOT NULL DEFAULT 0, archived_at TEXT);
  CREATE INDEX tasks_company ON tasks (company_id);
  CREATE INDEX tasks_project ON tasks (project_id);
  CREATE TABLE task_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL,
    title TEXT, context INTEGER NOT NULL DEFAULT 0, edited_at TEXT, files TEXT);
  CREATE INDEX task_notes_task ON task_notes (task_id);
  CREATE TABLE task_sessions (
    task_id INTEGER NOT NULL, session_id TEXT NOT NULL, linked_at TEXT NOT NULL, review INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (task_id, session_id));
  CREATE INDEX task_sessions_session ON task_sessions (session_id);
  CREATE TABLE task_repos (task_id INTEGER NOT NULL, repo TEXT NOT NULL, PRIMARY KEY (task_id, repo));
  CREATE TABLE task_overseer (task_id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, since TEXT NOT NULL);
  CREATE TABLE task_skills (task_id INTEGER NOT NULL, skill_id TEXT NOT NULL, PRIMARY KEY (task_id, skill_id));
  CREATE INDEX task_skills_skill ON task_skills (skill_id);

  CREATE TABLE skills (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,
    versions TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- Browsers signed in, AI apps connected and sessions given the tools: each token's listing, never the token.
  CREATE TABLE access_tokens (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT, last_used_at TEXT,
    device_id TEXT, session_id TEXT);
  CREATE INDEX access_tokens_session ON access_tokens (session_id);

  CREATE TABLE artifacts (url TEXT NOT NULL, session_id TEXT NOT NULL, at TEXT NOT NULL, label TEXT, context TEXT, PRIMARY KEY (url, session_id));
  CREATE INDEX artifacts_session ON artifacts (session_id);
  CREATE TABLE account_artifacts (url TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL, updated TEXT);
  `,
  // 2: each device's own worker token (only its hash), and who changed what through a token.
  `
  CREATE TABLE device_tokens (device_id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT);
  CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL);
  `,
  // 3: who wrote a skill (an AI app or a session's tools; none: the owner), and who last changed a note.
  `
  ALTER TABLE skills ADD COLUMN created_by TEXT;
  ALTER TABLE task_notes ADD COLUMN edited_by TEXT;
  `,
  // 4: what a session's tools reach (JSON ToolAccess; NULL: everything, as before), and roles: the
  // owner's standing instructions with the skills and tools they give, and which session has which.
  `
  ALTER TABLE access_tokens ADD COLUMN access TEXT;
  CREATE TABLE roles (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
    tools TEXT, skills TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE session_roles (session_id TEXT PRIMARY KEY, role_id TEXT NOT NULL, given_at TEXT NOT NULL);
  CREATE INDEX session_roles_role ON session_roles (role_id);
  `,
  // 5: the files a skill brings (imported as a zip): what they are (JSON SkillFiles) and their contents.
  `
  ALTER TABLE skills ADD COLUMN files TEXT;
  CREATE TABLE skill_files (skill_id TEXT NOT NULL, path TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (skill_id, path));
  `,
];
