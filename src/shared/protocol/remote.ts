// Remote access (experimental): cloud AI apps reaching the session tools over the internet, through
// the manager's own OAuth server or an AI app's token the owner allowed for it. What Access lists.

/** What a remote connection may do. None reaches terminals, keys or anything only the owner may. */
export const REMOTE_SCOPES = ['sessions:read', 'sessions:control', 'tasks:write'] as const;
export type RemoteScope = typeof REMOTE_SCOPES[number];

export const isRemoteScope = (value: unknown): value is RemoteScope => REMOTE_SCOPES.includes(value as RemoteScope);

/** Each scope in the owner's words, for the consent page and Access. */
export const REMOTE_SCOPE_WORDS: Record<RemoteScope, string> = {
  'sessions:read': 'See devices, sessions (their chats and screens), repositories, tasks and skills',
  'sessions:control': 'Start, prompt, stop, restart, resume and move AI sessions, and give them skills',
  'tasks:write': 'Add and update tasks, file repositories into companies and projects, and write skills',
};

/** An app that may ask the owner for a connection: registered by itself (dynamic registration) or by the owner. */
export interface RemoteClientInfo {
  id: string;
  /** The name it gave itself: not checked by anyone. */
  name: string;
  /** Where it may send the owner back to, by host. */
  redirectHosts: string[];
  registeredBy: 'self' | 'owner';
  /** It has a secret of its own (only its hash is kept). */
  confidential: boolean;
  createdAt: string;
}

/** A connection the owner approved: it lasts until taken back (each access token at most an hour). */
export interface RemoteGrantInfo {
  id: string;
  clientId: string;
  clientName: string;
  redirectHost: string;
  scopes: RemoteScope[];
  createdAt: string;
  lastUsedAt?: string;
}

/** An AI app's token (made under Access) the owner allowed over remote access, for apps that cannot sign in with OAuth. */
export interface RemoteTokenInfo {
  tokenId: string;
  name: string;
  scopes: RemoteScope[];
}

/** One call made over remote access. */
export interface RemoteCall {
  at: string;
  who: string;
  /** "tools/call list_sessions", "initialize", or what was refused. */
  call: string;
  address: string;
  outcome: string;
}

/** A time the owner opened in the dashboard during which one app may register and ask for a connection. */
export interface RemoteWindowInfo {
  openedAt: string;
  expiresAt: string;
  /** The app the owner expects (their words, for recognising the request). */
  app?: string;
  /** One more exact callback address allowed in this window (an app not known by default). */
  redirectUri?: string;
}

/** An app asking for a connection, waiting for the owner to approve or deny it in the dashboard. */
export interface RemoteRequestInfo {
  id: string;
  clientName: string;
  /** In full: where the app is sent back to with the code. */
  redirectUri: string;
  offered: RemoteScope[];
  ticked: RemoteScope[];
  /** Shown on the app's page too: approve only when both say the same. */
  code: string;
  /** Where the request came from. */
  address: string;
  createdAt: string;
  expiresAt: string;
}

/** Refused requests that carried no valid credentials, counted per minute (not logged one by one). */
export interface RemoteRefusalCount {
  minute: string;
  reason: string;
  count: number;
}

/** What GET /api/remote answers. */
export interface RemoteView {
  enabled: boolean;
  /** Why it is on in manager.json but not running. */
  problem?: string;
  publicUrl?: string;
  /** The address to give an AI app: publicUrl + /mcp. */
  mcpUrl?: string;
  registration: boolean;
  allowedRedirectUris: string[];
  /** Open: an app may register and ask now. */
  window?: RemoteWindowInfo;
  requests: RemoteRequestInfo[];
  clients: RemoteClientInfo[];
  grants: RemoteGrantInfo[];
  tokens: RemoteTokenInfo[];
  calls: RemoteCall[];
  refusals: RemoteRefusalCount[];
}
