// What remote access keeps in the manager's database: the apps that may ask for a connection, the
// connections (grants) the owner approved, their refresh tokens (only hashes, each used once), the
// AI app tokens allowed over remote access, and a log of every remote call.
//
// Its tables are made here, if missing, rather than in a numbered migration: remote access is
// optional, and an install that never turns it on gets empty tables and nothing else.
import { createHash } from 'node:crypto';
import type { RemoteCall, RemoteClientInfo, RemoteScope } from '../../shared/protocol/index.ts';
import { isRemoteScope } from '../../shared/protocol/index.ts';
import type { Db, Row } from '../store/db.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS remote_clients (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, auth_method TEXT NOT NULL, secret_hash TEXT,
  registered_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS remote_grants (
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL, scopes TEXT NOT NULL, redirect_uri TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT);
CREATE INDEX IF NOT EXISTS remote_grants_client ON remote_grants (client_id);
CREATE TABLE IF NOT EXISTS remote_refresh (
  hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE INDEX IF NOT EXISTS remote_refresh_grant ON remote_refresh (grant_id);
CREATE TABLE IF NOT EXISTS remote_tokens (token_id TEXT PRIMARY KEY, scopes TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS remote_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, who TEXT NOT NULL, call TEXT NOT NULL, address TEXT NOT NULL, outcome TEXT NOT NULL);
`;

/** Calls kept in the log. */
const CALLS_KEPT = 2000;

export const hashOf = (secret: string): string => createHash('sha256').update(secret).digest('hex');

export type AuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface StoredClient extends RemoteClientInfo {
  redirectUris: string[];
  authMethod: AuthMethod;
  secretHash?: string;
}

export interface StoredGrant {
  id: string;
  clientId: string;
  scopes: RemoteScope[];
  redirectUri: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface StoredRefresh {
  grantId: string;
  expiresAt: string;
  usedAt?: string;
}

const scopesOf = (text: unknown): RemoteScope[] => String(text ?? '').split(' ').filter(isRemoteScope);
const hostOf = (uri: string) => { try { return new URL(uri).host; } catch { return ''; } };

function clientOf(r: Row): StoredClient {
  const redirectUris = JSON.parse(String(r.redirect_uris)) as string[];
  return {
    id: String(r.id), name: String(r.name), redirectUris, redirectHosts: [...new Set(redirectUris.map(hostOf))],
    authMethod: String(r.auth_method) as AuthMethod, ...(r.secret_hash ? { secretHash: String(r.secret_hash) } : {}),
    registeredBy: r.registered_by === 'owner' ? 'owner' : 'self', confidential: !!r.secret_hash, createdAt: String(r.created_at),
  };
}

function grantOf(r: Row): StoredGrant {
  return {
    id: String(r.id), clientId: String(r.client_id), scopes: scopesOf(r.scopes), redirectUri: String(r.redirect_uri),
    createdAt: String(r.created_at), ...(r.last_used_at ? { lastUsedAt: String(r.last_used_at) } : {}),
  };
}

export class RemoteStore {
  private db: Db;

  constructor(db: Db) {
    this.db = db;
    db.raw.exec(SCHEMA);
  }

  // ---- Clients

  addClient(c: StoredClient): void {
    this.db.run('INSERT INTO remote_clients (id, name, redirect_uris, auth_method, secret_hash, registered_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      c.id, c.name, JSON.stringify(c.redirectUris), c.authMethod, c.secretHash ?? null, c.registeredBy, c.createdAt);
  }

  client(id: string): StoredClient | undefined {
    const r = this.db.get('SELECT * FROM remote_clients WHERE id = ?', id);
    return r ? clientOf(r) : undefined;
  }

  clients(): StoredClient[] {
    return this.db.all('SELECT * FROM remote_clients ORDER BY created_at DESC').map(clientOf);
  }

  clientCount(): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM remote_clients')?.n ?? 0);
  }

  /** Forgets apps that registered themselves before `before` and were never given a connection (a registration flood). */
  pruneUnused(before: string): void {
    this.db.run(`DELETE FROM remote_clients WHERE registered_by = 'self' AND created_at < ?
      AND id NOT IN (SELECT client_id FROM remote_grants)`, before);
  }

  /** Removes an app and every connection it has. */
  removeClient(id: string): boolean {
    return this.db.tx(() => {
      for (const g of this.db.all('SELECT id FROM remote_grants WHERE client_id = ?', id)) this.removeGrant(String(g.id));
      return this.db.run('DELETE FROM remote_clients WHERE id = ?', id).changes > 0;
    });
  }

  // ---- Grants and their refresh tokens

  addGrant(g: StoredGrant): void {
    this.db.run('INSERT INTO remote_grants (id, client_id, scopes, redirect_uri, created_at) VALUES (?, ?, ?, ?, ?)',
      g.id, g.clientId, g.scopes.join(' '), g.redirectUri, g.createdAt);
  }

  grant(id: string): StoredGrant | undefined {
    const r = this.db.get('SELECT * FROM remote_grants WHERE id = ?', id);
    return r ? grantOf(r) : undefined;
  }

  grants(): StoredGrant[] {
    return this.db.all('SELECT * FROM remote_grants ORDER BY COALESCE(last_used_at, created_at) DESC').map(grantOf);
  }

  touchGrant(id: string, at: string): void {
    this.db.run('UPDATE remote_grants SET last_used_at = ? WHERE id = ?', at, id);
  }

  /** Takes a connection back: its refresh tokens go with it, and its access tokens are refused from now on. */
  removeGrant(id: string): boolean {
    return this.db.tx(() => {
      this.db.run('DELETE FROM remote_refresh WHERE grant_id = ?', id);
      return this.db.run('DELETE FROM remote_grants WHERE id = ?', id).changes > 0;
    });
  }

  addRefresh(token: string, grantId: string, expiresAt: string): void {
    this.db.run('INSERT INTO remote_refresh (hash, grant_id, created_at, expires_at) VALUES (?, ?, ?, ?)', hashOf(token), grantId, new Date().toISOString(), expiresAt);
  }

  refresh(token: string): StoredRefresh | undefined {
    const r = this.db.get('SELECT * FROM remote_refresh WHERE hash = ?', hashOf(token));
    return r ? { grantId: String(r.grant_id), expiresAt: String(r.expires_at), ...(r.used_at ? { usedAt: String(r.used_at) } : {}) } : undefined;
  }

  /** Marks a refresh token used; false when it already was (two uses at once: only one wins). */
  useRefresh(token: string, at: string): boolean {
    return this.db.run('UPDATE remote_refresh SET used_at = ? WHERE hash = ? AND used_at IS NULL', at, hashOf(token)).changes > 0;
  }

  /** Drops refresh tokens long expired (used ones are kept until then, to notice one used again). */
  pruneRefresh(before: string): void {
    this.db.run('DELETE FROM remote_refresh WHERE expires_at < ?', before);
  }

  // ---- AI app tokens allowed over remote access

  tokenScopes(tokenId: string): RemoteScope[] | undefined {
    const r = this.db.get('SELECT scopes FROM remote_tokens WHERE token_id = ?', tokenId);
    return r ? scopesOf(r.scopes) : undefined;
  }

  tokens(): { tokenId: string; scopes: RemoteScope[] }[] {
    return this.db.all('SELECT token_id, scopes FROM remote_tokens').map(r => ({ tokenId: String(r.token_id), scopes: scopesOf(r.scopes) }));
  }

  /** No scopes: not allowed over remote access. */
  setTokenScopes(tokenId: string, scopes: RemoteScope[]): void {
    if (!scopes.length) this.db.run('DELETE FROM remote_tokens WHERE token_id = ?', tokenId);
    else this.db.run('INSERT INTO remote_tokens (token_id, scopes, at) VALUES (?, ?, ?) ON CONFLICT(token_id) DO UPDATE SET scopes = excluded.scopes',
      tokenId, scopes.join(' '), new Date().toISOString());
  }

  // ---- The log

  note(call: Omit<RemoteCall, 'at'>): void {
    const id = this.db.run('INSERT INTO remote_calls (at, who, call, address, outcome) VALUES (?, ?, ?, ?, ?)',
      new Date().toISOString(), call.who.slice(0, 80), call.call.slice(0, 120), call.address.slice(0, 64), call.outcome.slice(0, 200)).lastId;
    if (id % 100 === 0) this.db.run('DELETE FROM remote_calls WHERE id <= ?', id - CALLS_KEPT);
  }

  calls(limit = 100): RemoteCall[] {
    return this.db.all('SELECT at, who, call, address, outcome FROM remote_calls ORDER BY id DESC LIMIT ?', limit)
      .map(r => ({ at: String(r.at), who: String(r.who), call: String(r.call), address: String(r.address), outcome: String(r.outcome) }));
  }
}
