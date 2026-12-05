// The OAuth 2.1 authorization server remote access needs (as MCP's authorization spec asks of a
// remote server): metadata, dynamic client registration (can be turned off; redirects only to the
// hosts the owner allows), the authorization code flow with PKCE (S256 only), short-lived signed
// access tokens for the /mcp resource, rotating refresh tokens kept only as hashes (one used twice
// takes the whole connection back), and revocation. HTTP is left to server.ts; this is the logic.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { RemoteScope } from '../../shared/protocol/index.ts';
import { REMOTE_SCOPES, isRemoteScope } from '../../shared/protocol/index.ts';
import { safeEqual } from '../auth/compare.ts';
import type { Principal } from './inprocess.ts';
import type { KeyRing } from './keys.ts';
import type { AuthMethod, RemoteStore, StoredClient, StoredGrant } from './store.ts';
import { hashOf } from './store.ts';

/** An access token lives this long (at most an hour; revocation is checked on every call anyway). */
export const ACCESS_SECONDS = 1800;
/** An authorization code is good this long, once. */
export const CODE_SECONDS = 60;
/** The owner has this long on the consent page. */
const PENDING_SECONDS = 600;
/** A refresh token is good this long, once (each use gives a new one). */
const REFRESH_DAYS = 30;
const MAX_CLIENTS = 100;
const MAX_PENDING = 200;
const NOTE_USE_MS = 5 * 60_000;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

export class OAuthError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface OAuthSettings {
  /** The public address: the issuer, and (with /mcp) the resource tokens are for. */
  issuer: string;
  allowedRedirectHosts: string[];
  registration: boolean;
}

/** An authorization the owner has yet to approve or deny on the consent page. */
export interface Pending {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  challenge: string;
  /** The scopes the owner may give, and those ticked to begin with. */
  offered: RemoteScope[];
  ticked: RemoteScope[];
  expiresAt: number;
}

interface Code {
  clientId: string;
  redirectUri: string;
  challenge: string;
  scopes: RemoteScope[];
  expiresAt: number;
  /** Set once exchanged: a second exchange takes that connection back. */
  grantId?: string;
}

export interface ClientAuth {
  /** From an Authorization: Basic header. */
  basic?: { id: string; secret: string };
}

export interface TokenAnswer {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export const cleanName = (text: unknown): string =>
  (typeof text === 'string' ? text.replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60) : '') || 'Unnamed app';

/** The value of an Authorization: Basic header, as RFC 6749 2.3.1 encodes it. */
export function basicAuth(header: string | undefined): ClientAuth['basic'] {
  const m = header?.match(/^Basic\s+([A-Za-z0-9+/=]{1,2048})$/i);
  if (!m) return undefined;
  const text = Buffer.from(m[1]!, 'base64').toString('utf8');
  const at = text.indexOf(':');
  if (at < 0) return undefined;
  try {
    return { id: decodeURIComponent(text.slice(0, at).replace(/\+/g, ' ')), secret: decodeURIComponent(text.slice(at + 1).replace(/\+/g, ' ')) };
  } catch {
    return undefined;
  }
}

const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const secret = () => randomBytes(32).toString('base64url');

function withParams(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.href;
}

export class OAuth {
  readonly issuer: string;
  readonly resource: string;
  private store: RemoteStore;
  private keys: KeyRing;
  private settings: OAuthSettings;
  private now: () => number;
  private pending = new Map<string, Pending>();
  private codes = new Map<string, Code>();
  private noted = new Map<string, number>();

  constructor(store: RemoteStore, keys: KeyRing, settings: OAuthSettings, now: () => number = Date.now) {
    this.store = store;
    this.keys = keys;
    this.settings = settings;
    this.now = now;
    this.issuer = settings.issuer;
    this.resource = `${settings.issuer}/mcp`;
  }

  /** RFC 8414: what this authorization server does, at /.well-known/oauth-authorization-server. */
  metadata(): Record<string, unknown> {
    const methods: AuthMethod[] = ['none', 'client_secret_basic', 'client_secret_post'];
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      ...(this.settings.registration ? { registration_endpoint: `${this.issuer}/oauth/register` } : {}),
      revocation_endpoint: `${this.issuer}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: methods,
      revocation_endpoint_auth_methods_supported: methods,
      scopes_supported: [...REMOTE_SCOPES],
      authorization_response_iss_parameter_supported: true,
    };
  }

  /** RFC 9728: what the /mcp resource is and who issues its tokens. */
  resourceMetadata(): Record<string, unknown> {
    return {
      resource: this.resource, authorization_servers: [this.issuer], scopes_supported: [...REMOTE_SCOPES],
      bearer_methods_supported: ['header'], resource_name: 'Session Manager (experimental remote access)',
    };
  }

  /** Whether an app may send the owner back to this address: https (or http on this machine) to a host the owner allows. */
  redirectAllowed(uri: unknown): uri is string {
    if (typeof uri !== 'string' || uri.length > 500) return false;
    let url: URL;
    try { url = new URL(uri); } catch { return false; }
    if (url.hash || url.username || url.password) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!this.settings.allowedRedirectHosts.includes(host)) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(host));
  }

  /** RFC 7591: an app registers itself (or the owner registers one). The secret, if any, is shown only now. */
  register(body: Record<string, unknown>, by: 'self' | 'owner'): { client: StoredClient; secret?: string } {
    if (by === 'self' && !this.settings.registration) {
      throw new OAuthError('access_denied', 'Apps cannot register themselves here: the owner adds them under Access in the dashboard.', 403);
    }
    if (this.store.clientCount() >= MAX_CLIENTS) this.store.pruneUnused(new Date(this.now() - 3_600_000).toISOString());
    if (this.store.clientCount() >= MAX_CLIENTS) throw new OAuthError('invalid_client_metadata', 'Too many apps are registered: the owner can remove some under Access.');
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(u => this.redirectAllowed(u))) {
      throw new OAuthError('invalid_redirect_uri', `Each redirect URI must be https to one of these hosts: ${this.settings.allowedRedirectHosts.join(', ') || 'none (the owner allows none)'}.`);
    }
    const method = body.token_endpoint_auth_method ?? 'client_secret_basic';
    if (method !== 'none' && method !== 'client_secret_basic' && method !== 'client_secret_post') {
      throw new OAuthError('invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_basic or client_secret_post.');
    }
    const grants = body.grant_types ?? ['authorization_code'];
    if (!Array.isArray(grants) || !grants.includes('authorization_code') || !grants.every(g => g === 'authorization_code' || g === 'refresh_token')) {
      throw new OAuthError('invalid_client_metadata', 'grant_types may be authorization_code and refresh_token only.');
    }
    const responses = body.response_types ?? ['code'];
    if (!Array.isArray(responses) || !responses.every(r => r === 'code')) throw new OAuthError('invalid_client_metadata', 'response_types may be code only.');
    const given = method === 'none' ? undefined : secret();
    const client: StoredClient = {
      id: randomUUID(), name: cleanName(body.client_name), redirectUris: [...new Set(uris as string[])], redirectHosts: [],
      authMethod: method, ...(given ? { secretHash: hashOf(given) } : {}), registeredBy: by, confidential: !!given,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.store.addClient(client);
    return { client: this.store.client(client.id)!, ...(given ? { secret: given } : {}) };
  }

  /** The registration answer RFC 7591 gives. */
  registration(client: StoredClient, given?: string): Record<string, unknown> {
    return {
      client_id: client.id, client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000), client_name: client.name,
      redirect_uris: client.redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: client.authMethod, ...(given ? { client_secret: given, client_secret_expires_at: 0 } : {}),
    };
  }

  /**
   * An authorization request: an error to show (never sent to an address not proven to be the
   * app's), an error to send back to the app, or a request for the owner to decide on.
   */
  begin(q: URLSearchParams): { pending: Pending } | { show: string } | { redirect: string } {
    const client = this.store.client(q.get('client_id') ?? '');
    if (!client) return { show: 'This app is not registered here (or the owner removed it). Add the connector again.' };
    const asked = q.get('redirect_uri');
    const redirectUri = asked === null && client.redirectUris.length === 1 ? client.redirectUris[0]! : asked ?? '';
    if (!client.redirectUris.includes(redirectUri) || !this.redirectAllowed(redirectUri)) {
      return { show: 'The address this app asked to be sent back to is not one it registered, or not a host the owner allows.' };
    }
    const state = q.get('state') ?? undefined;
    const fail = (error: string, description: string) => ({ redirect: withParams(redirectUri, { error, error_description: description, state, iss: this.issuer }) });
    if (state !== undefined && state.length > 1000) return fail('invalid_request', 'state is too long');
    if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
    const challenge = q.get('code_challenge') ?? '';
    if (q.get('code_challenge_method') !== 'S256' || !CHALLENGE.test(challenge)) return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    const resource = q.get('resource');
    if (resource !== null && resource.replace(/\/$/, '') !== this.resource) return fail('invalid_target', `Tokens here are for ${this.resource} only`);
    const requested = (q.get('scope') ?? '').split(' ').filter(isRemoteScope);
    this.prune();
    if (this.pending.size >= MAX_PENDING) return fail('temporarily_unavailable', 'Too many requests are waiting');
    const pending: Pending = {
      id: secret(), clientId: client.id, clientName: client.name, redirectUri, ...(state !== undefined ? { state } : {}), challenge,
      offered: requested.length ? [...new Set(requested)] : [...REMOTE_SCOPES], ticked: requested.length ? [...new Set(requested)] : ['sessions:read'],
      expiresAt: this.now() + PENDING_SECONDS * 1000,
    };
    this.pending.set(pending.id, pending);
    return { pending };
  }

  /** The request still waiting on the consent page. */
  waiting(id: string): Pending | undefined {
    const p = this.pending.get(id);
    if (p && p.expiresAt <= this.now()) this.pending.delete(id);
    return p && p.expiresAt > this.now() ? p : undefined;
  }

  /** The owner approved (with these scopes, of those offered): where to send the browser, with a code good once. */
  approve(id: string, chosen: RemoteScope[]): string {
    const p = this.waiting(id);
    if (!p) throw new OAuthError('invalid_request', 'This request ran out or was answered already: start again from the app.');
    const scopes = p.offered.filter(s => chosen.includes(s));
    if (!scopes.length) throw new OAuthError('invalid_scope', 'Tick at least one thing it may do, or deny it.');
    this.pending.delete(id);
    this.prune();
    const code = secret();
    this.codes.set(hashOf(code), { clientId: p.clientId, redirectUri: p.redirectUri, challenge: p.challenge, scopes, expiresAt: this.now() + CODE_SECONDS * 1000 });
    return withParams(p.redirectUri, { code, state: p.state, iss: this.issuer });
  }

  /** The owner said no: where to send the browser. */
  deny(id: string): string | undefined {
    const p = this.waiting(id);
    if (!p) return undefined;
    this.pending.delete(id);
    return withParams(p.redirectUri, { error: 'access_denied', error_description: 'The owner did not allow it', state: p.state, iss: this.issuer });
  }

  /** The token endpoint: a code (with its PKCE verifier) or a refresh token for new tokens. */
  token(form: URLSearchParams, auth: ClientAuth): TokenAnswer {
    const client = this.client(form, auth);
    const resource = form.get('resource');
    if (resource !== null && resource.replace(/\/$/, '') !== this.resource) throw new OAuthError('invalid_target', `Tokens here are for ${this.resource} only`);
    const type = form.get('grant_type');
    if (type === 'authorization_code') return this.exchange(form, client);
    if (type === 'refresh_token') return this.refresh(form, client);
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  }

  /** RFC 7009: takes back the connection a refresh or access token of this client belongs to. Unknown tokens are no error. */
  revoke(form: URLSearchParams, auth: ClientAuth): void {
    const client = this.client(form, auth);
    const token = form.get('token') ?? '';
    const refresh = token ? this.store.refresh(token) : undefined;
    const grantId = refresh?.grantId ?? this.claims(token)?.gid;
    const grant = grantId ? this.store.grant(grantId) : undefined;
    if (grant?.clientId === client.id) this.store.removeGrant(grant.id);
  }

  /** Who an access token speaks for, if it is good and its connection was not taken back. */
  verify(token: string): Principal | undefined {
    const claims = this.claims(token);
    const grant = claims ? this.store.grant(claims.gid) : undefined;
    if (!claims || !grant || grant.clientId !== claims.client_id) return undefined;
    const client = this.store.client(grant.clientId);
    if (!client) return undefined;
    const now = this.now();
    if (now - (this.noted.get(grant.id) ?? 0) >= NOTE_USE_MS) {
      this.noted.set(grant.id, now);
      this.store.touchGrant(grant.id, new Date(now).toISOString());
    }
    const given = claims.scope.split(' ');
    return { kind: 'oauth', id: grant.id, name: `${client.name} (remote)`.slice(0, 40), scopes: grant.scopes.filter(s => given.includes(s)), clientId: client.id };
  }

  private claims(token: string) {
    const v = this.keys.verify(token, { issuer: this.issuer, audience: this.resource }, Math.floor(this.now() / 1000));
    return v.ok ? v.claims : undefined;
  }

  /** The app calling the token or revocation endpoint, authenticated as it registered. */
  private client(form: URLSearchParams, auth: ClientAuth): StoredClient {
    const formId = form.get('client_id');
    if (auth.basic && formId !== null && formId !== auth.basic.id) throw new OAuthError('invalid_request', 'Two different client ids');
    const client = this.store.client(auth.basic?.id ?? formId ?? '');
    if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401);
    if (client.authMethod === 'none') return client;
    const given = auth.basic?.secret ?? form.get('client_secret') ?? '';
    if (!given || !client.secretHash || !safeEqual(hashOf(given), client.secretHash)) throw new OAuthError('invalid_client', 'Client authentication failed', 401);
    return client;
  }

  private exchange(form: URLSearchParams, client: StoredClient): TokenAnswer {
    const key = hashOf(form.get('code') ?? '');
    const code = this.codes.get(key);
    if (!code || code.clientId !== client.id) throw new OAuthError('invalid_grant', 'Unknown or expired code');
    if (code.grantId) {
      // A code used twice: someone else may have it. The connection made with it is taken back.
      this.store.removeGrant(code.grantId);
      throw new OAuthError('invalid_grant', 'This code was used already; the connection made with it was taken back');
    }
    if (code.expiresAt <= this.now()) {
      this.codes.delete(key);
      throw new OAuthError('invalid_grant', 'Unknown or expired code');
    }
    if (form.get('redirect_uri') !== null && form.get('redirect_uri') !== code.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri does not match');
    const verifier = form.get('code_verifier') ?? '';
    if (!VERIFIER.test(verifier) || !safeEqual(challengeOf(verifier), code.challenge)) throw new OAuthError('invalid_grant', 'code_verifier does not match');
    const grant: StoredGrant = { id: randomUUID(), clientId: client.id, scopes: code.scopes, redirectUri: code.redirectUri, createdAt: new Date(this.now()).toISOString() };
    this.store.addGrant(grant);
    code.grantId = grant.id;
    return this.issue(grant, grant.scopes);
  }

  private refresh(form: URLSearchParams, client: StoredClient): TokenAnswer {
    const token = form.get('refresh_token') ?? '';
    const kept = token ? this.store.refresh(token) : undefined;
    const grant = kept ? this.store.grant(kept.grantId) : undefined;
    if (!kept || !grant || grant.clientId !== client.id) throw new OAuthError('invalid_grant', 'Unknown refresh token');
    const at = new Date(this.now()).toISOString();
    if (kept.usedAt || !this.store.useRefresh(token, at)) {
      // Used before: it was copied. The whole connection is taken back; the app must ask the owner again.
      this.store.removeGrant(grant.id);
      throw new OAuthError('invalid_grant', 'This refresh token was used already; the connection was taken back');
    }
    if (Date.parse(kept.expiresAt) <= this.now()) throw new OAuthError('invalid_grant', 'The refresh token ran out');
    const asked = form.get('scope');
    const scopes = asked === null ? grant.scopes : asked.split(' ').filter(isRemoteScope);
    if (!scopes.length || !scopes.every(s => grant.scopes.includes(s))) throw new OAuthError('invalid_scope', 'Only scopes the owner gave can be asked for');
    return this.issue(grant, scopes);
  }

  private issue(grant: StoredGrant, scopes: RemoteScope[]): TokenAnswer {
    const now = Math.floor(this.now() / 1000);
    const access = this.keys.sign({
      iss: this.issuer, aud: this.resource, sub: 'owner', client_id: grant.clientId, scope: scopes.join(' '),
      gid: grant.id, jti: randomUUID(), iat: now, exp: now + ACCESS_SECONDS,
    });
    const refresh = secret();
    this.store.addRefresh(refresh, grant.id, new Date(this.now() + REFRESH_DAYS * 86_400_000).toISOString());
    this.store.pruneRefresh(new Date(this.now() - REFRESH_DAYS * 86_400_000).toISOString());
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: scopes.join(' ') };
  }

  /** Forgets requests and codes that ran out (a used code is kept a while longer, to notice it used again). */
  private prune(): void {
    const now = this.now();
    for (const [id, p] of this.pending) if (p.expiresAt <= now) this.pending.delete(id);
    for (const [key, c] of this.codes) if (c.expiresAt + 10 * 60_000 <= now) this.codes.delete(key);
  }
}
