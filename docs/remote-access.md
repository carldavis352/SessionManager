# Remote access for cloud AI apps

> **Experimental — untested with real cloud services.** This is built to the MCP and OAuth
> specifications and tested locally (unit and integration tests against an in-process manager),
> but it has not been tried with Claude's custom connectors, ChatGPT's connectors or any other
> hosted client. Expect rough edges. It is **off by default**, and the safest setup is still to
> leave it off.

Remote access lets an AI app that runs in the cloud (a Claude custom connector, a ChatGPT
connector, any remote MCP client) use the [session tools](mcp.md) over the internet: list and read
sessions, start and prompt them, keep tasks. It adds a second listener to the manager that serves
only the remote MCP endpoint, its OAuth sign-in and a consent page.

- [Why Tailscale-only is the default](#why-tailscale-only-is-the-default)
- [Threat model](#threat-model)
- [What is never exposed](#what-is-never-exposed)
- [Turning it on](#turning-it-on): [Caddy](#behind-caddy) · [Cloudflare Tunnel](#behind-cloudflare-tunnel) · [own certificate](#with-your-own-certificate)
- [Adding it to an AI app](#adding-it-to-an-ai-app): [Claude](#claude-custom-connector) · [ChatGPT](#chatgpt-connector) · [apps without OAuth](#apps-that-cannot-sign-in-with-oauth)
- [Scopes](#scopes)
- [Seeing and taking back connections](#seeing-and-taking-back-connections)
- [Settings](#settings) · [How it works](#how-it-works) · [Turning it off](#turning-it-off)

## Why Tailscale-only is the default

Normally nothing of Session Manager is on the internet: the dashboard, the API and the workers'
connections are reachable only inside your tailnet, where every device is one of yours and
WireGuard encrypts the traffic. A cloud AI app is not on your tailnet, so to reach the tools it
needs an address on the public internet. That address can be found and attacked by anyone, and
what stands behind it can start AI sessions on your computers. Only turn it on if you want a cloud
app to drive your sessions, and turn it off again when you no longer do.

## Threat model

What it defends against, and how:

| Threat | Defence |
| --- | --- |
| Someone on the internet calling the tools | Every `/mcp` call needs a bearer token: an access token this manager signed (Ed25519, at most an hour, for this `/mcp` address and issuer only), or an AI app token you explicitly allowed remotely. The connection behind it is checked on every call, so taking it back works at once. |
| A malicious app tricking you into approving it | The consent page shows the name the app gave itself (marked as unchecked), the host it will send you back to, and each scope, which you can untick. Redirects go only to hosts you allow (`claude.ai`, `claude.com`, `chatgpt.com` by default), over https. Approving needs your dashboard password (or the dashboard token, or a dashboard sign-in in that browser). |
| A stolen authorization code | PKCE with S256 is required; a code works once, for one minute, for the app and redirect it was issued to. A code used twice takes back the connection made with it. |
| A stolen refresh token | Refresh tokens rotate on every use and are stored only as hashes. One used twice (the app and a thief both using it) takes the whole connection back. |
| Forged or confused tokens | Only `EdDSA` with this manager's own keys is accepted: no `none`, no `HS256` signed with the public key, no keys carried in the token. Issuer, audience and lifetime are checked. |
| Password guessing on the consent page | The dashboard's own throttling (per address and overall), plus a limit of 20 sign-in, registration and token requests a minute per address. |
| Floods | Rate limits per address and per connection (`rateLimit`), 1 MB bodies on `/mcp`, 16 KB elsewhere, header and request time limits. |
| DNS rebinding, other sites in your browser | Only requests naming the public address's host are answered (421 otherwise). `/mcp` and the token endpoints refuse browser origins other than the public address and the allowed app hosts. The consent form refuses posts from any other page and cannot be framed. |
| Plain-text interception | It never serves plain http to the network: either it has its own certificate, or (`"tls": "proxy"`) it listens on 127.0.0.1 only behind a TLS proxy. HSTS on every answer. |
| A bug in the remote part reaching the dashboard | The remote listener has no route to the dashboard, its API, `/ui` or `/worker`; WebSocket upgrades are refused. Tools call the API in-process with an AI-app-level identity and an allow-list of the exact routes the tools use. |

What it does **not** defend against: a compromised AI provider or AI app account (whoever controls
the app's side of an approved connection can do what its scopes allow); prompt injection that makes
the AI misuse the tools it was given (give the narrowest scopes you can); your TLS proxy or its
account being compromised; a weak dashboard password. Everything a remote connection does is shown
in the dashboard and logged, so you can see it and take the connection back.

## What is never exposed

Whatever the token, a remote connection can never:

- reach the dashboard, its API (`/api/*`), the page socket (`/ui`) or the workers' socket (`/worker`);
- read, type into, start, stop or move the owner's terminals, or send raw keys;
- change the password, tokens, computers, upload folders, or give a session the tools;
- remove sessions or delete anything;
- use the dashboard token, a browser's sign-in or a session's token (refused remotely).

It reaches only what the session tools use, and of that only what its scopes cover.

## Turning it on

On the manager's computer (add `--data-dir` if it keeps its files elsewhere). You need a public
name (here `session.example.com`) that reaches this computer, and TLS for it. Then restart the
manager. `--dry-run` shows what would change without writing anything.

The command writes the `remote` block of `manager.json` and makes the signing keys in the data
folder (`remote-keys.json`, readable by this account only).

```sh
session-manager remote status
```

says whether it is on, its address, the keys, and whether the running manager started it (and if
not, why: a problem keeps remote access off and is printed in the manager's log; the dashboard
keeps running).

### Behind Caddy

Caddy gets and renews a certificate by itself. Remote access listens on 127.0.0.1 only:

```sh
session-manager remote enable --public-url https://session.example.com --proxy --trust-proxy
```

```caddyfile
session.example.com {
    reverse_proxy 127.0.0.1:7445
}
```

`--trust-proxy` makes it believe the `X-Forwarded-For` Caddy sets (from 127.0.0.1 only), so rate
limits count each client's address rather than the proxy's.

### Behind Cloudflare Tunnel

No open port on your router: `cloudflared` connects out to Cloudflare.

```sh
session-manager remote enable --public-url https://session.example.com --proxy --trust-proxy
cloudflared tunnel create session-manager
cloudflared tunnel route dns session-manager session.example.com
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: session-manager
credentials-file: /home/alex/.cloudflared/<tunnel id>.json
ingress:
  - hostname: session.example.com
    service: http://127.0.0.1:7445
  - service: http_status:404
```

Leave Cloudflare's "HTTP Host header" setting alone: the listener answers only to
`session.example.com`. Do not put Cloudflare Access (its own sign-in page) in front: the AI apps
cannot pass it.

### With your own certificate

The listener serves TLS itself, on all addresses by default:

```sh
session-manager remote enable --public-url https://session.example.com:7445 \
  --tls-cert /etc/ssl/session.example.com/fullchain.pem --tls-key /etc/ssl/session.example.com/privkey.pem
```

Include the port in `--public-url` when it is not 443. Open that port in the firewall; the
certificate must be valid for the name (a self-signed one will not work with cloud apps). The
manager reads the files when it starts: restart it after renewing them.

## Adding it to an AI app

The address to give is the public address with `/mcp`, e.g. `https://session.example.com/mcp`
(Access → Remote AI connections shows it). The app finds the sign-in by itself (OAuth metadata at
`/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`), registers
itself, and opens the consent page in your browser. Approve it with your dashboard password,
choosing what it may do.

These steps follow each app's documentation at the time of writing; they have not been tried.

### Claude custom connector

Claude (web or desktop): Settings → Connectors → Add custom connector. Name it, paste the `/mcp`
address, and add it; then Connect, which opens the consent page. Claude sends you back to
`claude.ai` (or `claude.com`), both allowed by default.

### ChatGPT connector

ChatGPT: Settings → Connectors (with developer mode on, if your plan asks for it) → Create. Paste
the `/mcp` address and choose OAuth. ChatGPT sends you back to `chatgpt.com`, allowed by default.

If an app cannot register itself (or you turned registration off with `--no-registration`), add it
under Access → Remote AI connections → Add an app by hand, with its redirect URI, and give the app
the client ID (and secret) shown once.

### Apps that cannot sign in with OAuth

Make an AI app token under Access → AI apps, then under Remote AI connections choose what it may do
remotely (it is off until you do). The app sends it as `Authorization: Bearer <token>` to the `/mcp`
address. Such a token does not expire until you take it back: prefer OAuth where the app has it.

## Scopes

| Scope | Tools |
| --- | --- |
| `sessions:read` | `list_devices`, `find_folders`, `list_sessions`, `read_session`, `list_repos`, `list_companies`, `list_tasks`, `read_task`, `list_skills`, `read_skill` |
| `sessions:control` | `start_session`, `send_prompt`, `stop_session`, `restart_session`, `resume_session`, `move_session`, `give_skills` |
| `tasks:write` | `add_task`, `update_task`, `file_repos`, `add_company`, `add_project`, `save_skill` |
| `tasks:write` and `sessions:control` | `continue_task` |

A connection lists only the tools its scopes cover; calling another is refused (HTTP 403,
`insufficient_scope`) before it runs. Within its scopes it follows the same rules as an AI app
token (see [what the tools can and cannot do](mcp.md#what-the-tools-can-and-cannot-do)). When an app
asks for no scopes, the consent page offers all three with only `sessions:read` ticked.

## Seeing and taking back connections

Access → Remote AI connections lists:

- **Connections**: each app you approved, the host it goes back to, its scopes, when it was approved
  and last used. Take back stops it at once (its access and refresh tokens are refused from the
  next call).
- **Apps registered**: remove one to take back all its connections too.
- **AI app tokens allowed remotely**.
- **Recent remote calls**: every call (who, which tool, when, from which address, and how it went),
  every consent decision and token request. What a connection changed also appears in the
  dashboard's own record of AI app changes, named `<app> (remote)`.

An app can also revoke its own tokens (`/oauth/revoke`, RFC 7009).

## Settings

`manager.json`:

```json
"remote": {
  "enabled": true,
  "port": 7445,
  "host": "127.0.0.1",
  "publicUrl": "https://session.example.com",
  "tls": "proxy",
  "trustProxy": true,
  "allowedRedirectHosts": ["claude.ai", "claude.com", "chatgpt.com"],
  "registration": true,
  "rateLimit": { "perMinute": 120, "perClientPerMinute": 60 }
}
```

| Setting | Default | |
| --- | --- | --- |
| `enabled` | `false` | Nothing listens unless this is `true`. |
| `port`, `host` | `7445`, `0.0.0.0` | Where the listener is. With `"tls": "proxy"` the host must be a loopback address. |
| `publicUrl` | none | The https address apps use, without a path. It is the OAuth issuer; tokens are for `publicUrl/mcp`; it is the only Host answered. |
| `tls` | none | `{ "cert": <full path>, "key": <full path> }`, or `"proxy"`. Required. |
| `trustProxy` | `false` | Believe `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` from a proxy on this machine. |
| `allowedRedirectHosts` | `claude.ai`, `claude.com`, `chatgpt.com` | Where apps may send you back after the consent page (https; plain http only to `localhost` when you list it). |
| `registration` | `true` | Apps may register themselves (dynamic client registration). Off: you add them under Access. |
| `rateLimit` | 120 and 60 | Requests a minute per address, and per connection. |

`session-manager remote rotate-keys` makes a new signing key; the one before keeps verifying tokens
already issued (at most an hour), older ones are dropped. Restart the manager after it.

## How it works

- **Transport**: MCP Streamable HTTP, protocol revision `2025-06-18` (the one the stdio server
  speaks; `2025-03-26` and `2025-11-25` are accepted in `MCP-Protocol-Version`). One JSON-RPC
  message per POST to `/mcp`; requests are answered as JSON, or as a short Server-Sent Events stream
  when the client accepts it (tool calls that wait for a session's reply send keep-alives).
  Notifications get 202. It is stateless: no `Mcp-Session-Id`, and `GET`/`DELETE` answer 405.
  Batches are refused. A client that disconnects cancels its call.
- **Authorization**: OAuth 2.1 as MCP's authorization spec asks: protected resource metadata
  (RFC 9728), authorization server metadata (RFC 8414), dynamic client registration (RFC 7591),
  authorization code with PKCE S256, resource indicators (RFC 8707: tokens are for the `/mcp`
  address only), `iss` in the authorization response (RFC 9207), rotating refresh tokens (30 days,
  each used once) and revocation (RFC 7009). Access tokens are JWTs (`at+jwt`, EdDSA) valid for 30
  minutes.
- **Tools**: the same tool code as the stdio server. Instead of calling the manager over HTTP with
  a token, they call its API routes in-process, as an AI app would, so every existing rule applies.

## Turning it off

```sh
session-manager remote disable
```

and restart the manager. The listener is gone; approved connections, registered apps and keys are
kept (and still listed under Access, where you can take them back) for when it is turned on again.
To remove everything, take back the connections and apps under Access, then delete
`remote-keys.json` from the data folder. Remember to remove the DNS name or tunnel too.
