# Remote access for cloud AI apps

> **Experimental — untested with real cloud services.** This is built to the MCP and OAuth
> specifications and tested locally (unit and integration tests against an in-process manager),
> but it has not been tried with Claude's custom connectors, ChatGPT's connectors or any other
> hosted client. Expect rough edges. It is **off by default**, and the safest setup is still to
> leave it off.

Remote access lets an AI app that runs in the cloud (a Claude custom connector, a ChatGPT
connector, any remote MCP client) use the [session tools](mcp.md) over the internet: list and read
sessions, start and prompt them, keep tasks. It adds a second listener to the manager that serves
only the remote MCP endpoint, its OAuth sign-in and a page that waits while you approve the
connection in your dashboard. Nothing on the internet-facing side ever asks for your password.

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
| A stranger connecting an app of their own | Apps can register and ask for a connection only while you allow one (Access → Remote AI connections → Allow a new connection, ten minutes). Each request waits until you approve or deny it **in the dashboard**, which shows the app's name, its full callback address, the scopes (you can untick any), the address it asked from, and a six-character code that the app's page shows too: approve only when the codes match. An approval closes the window; three requests denied or left to run out (after ten minutes) close it too. |
| A malicious app sending the code elsewhere | Apps are sent back only to exact callback addresses: by default the documented Claude and ChatGPT ones (verify them against the apps' current docs), or one you give for one window. No other host, port, query or written variant is accepted. |
| Password guessing | There is nothing to guess: the remote side takes no password, dashboard token or dashboard sign-in, and nothing it does touches the dashboard's own sign-in or its limits. Approving needs the owner signed in on the dashboard page itself (not the dashboard token, which an overseer session's tools hold). |
| A stolen authorization code | PKCE with S256 is required; a code works once, for one minute, for the app and redirect it was issued to. A code used twice takes back the connection made with it. |
| A stolen refresh token | Refresh tokens rotate on every use and are stored only as hashes. One used twice (the app and a thief both using it) takes the whole connection back. |
| Forged or confused tokens | Only `EdDSA` with this manager's own keys is accepted: no `none`, no `HS256` signed with the public key, no keys carried in the token. Issuer, audience and lifetime are checked. |
| Floods | Rate limits per address (IPv6 by /64) and per connection (`rateLimit`), 20 registration, authorization and token requests a minute per address, at most 16 requests at once per address (and 32 connections with its own TLS), 1 MB bodies on `/mcp` and 8 KB elsewhere, bodies cut off after 10 seconds, at most three requests waiting per app and per address and five registrations per address in a window. Refused requests without valid credentials are counted per minute (shown under Access), not logged one by one. |
| DNS rebinding, other sites in your browser | Only requests naming the public address's host are answered (421 otherwise). `/mcp` and the token endpoints refuse browser origins other than the public address and the allowed app hosts. The waiting page has no form and cannot be framed. |
| Plain-text interception | It never serves plain http to the network: either it has its own certificate, or (`"tls": "proxy"`) it listens on 127.0.0.1 only behind a TLS proxy. HSTS on every answer. |
| A bug in the remote part reaching the dashboard | The remote listener has no route to the dashboard, its API, `/ui` or `/worker`; WebSocket upgrades are refused. Tools call the API in-process with an AI-app-level identity and an allow-list of the exact routes the tools use. |

What it does **not** defend against: a compromised AI provider or AI app account (whoever controls
the app's side of an approved connection can do what its scopes allow); prompt injection that makes
the AI misuse the tools it was given (give the narrowest scopes you can); your TLS proxy or its
account being compromised; approving a request without checking its code. Everything a remote connection does is shown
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

The command writes the `remote` block of `manager.json` and makes the signing keys in a folder of
their own in the data folder (`remote/keys.json`): the folder is made this account's only (0700, and
on Windows an access list for this account alone) before the keys go in, and the file is 0600.

```sh
session-manager remote status
```

says whether it is on, its address, the keys, and whether the running manager started it (and if
not, why: a problem keeps remote access off and is printed in the manager's log; the dashboard
keeps running).

### Behind Caddy

Caddy gets and renews a certificate by itself. Remote access listens on 127.0.0.1 only:

```sh
session-manager remote enable --public-url https://session.example.com --proxy
```

```caddyfile
session.example.com {
    reverse_proxy 127.0.0.1:7445
}
```

In proxy mode the listener is on 127.0.0.1 only, so it believes the `X-Forwarded-For` and
`X-Forwarded-Proto` the proxy sets: rate limits count each client's address rather than the
proxy's. Make sure the proxy sets them (Caddy and `cloudflared` do). `--trust-proxy` additionally
believes `X-Forwarded-Host`, for a proxy that rewrites the Host header; leave it off otherwise.

### Behind Cloudflare Tunnel

No open port on your router: `cloudflared` connects out to Cloudflare.

```sh
session-manager remote enable --public-url https://session.example.com --proxy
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
(Access → Remote AI connections shows it). Each time:

1. In the dashboard, open Access → Remote AI connections and choose **Allow a new connection for
   10 minutes** (optionally naming the app you are about to add; for an app whose callback is not
   in the list shown there, give its exact callback address).
2. Add the connector in the app. It finds the sign-in by itself (OAuth metadata at
   `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`), registers
   itself, and opens a page that says *Waiting for approval in your dashboard* with a code.
3. In the dashboard the request appears with the same code, the app's name, its full callback
   address, the address it asked from and the scopes. Untick what it should not have and approve
   (or deny). The app's page goes on by itself.

`session-manager remote status` also shows whether a window is open and what waits in it.

These steps follow each app's documentation at the time of writing; they have not been tried.

### Claude custom connector

Claude (web or desktop): Settings → Connectors → Add custom connector. Name it, paste the `/mcp`
address, and add it; then Connect, which opens the waiting page. Claude's callbacks
(`https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`) are allowed
by default; check them against Claude's current documentation.

### ChatGPT connector

ChatGPT: Settings → Connectors (with developer mode on, if your plan asks for it) → Create. Paste
the `/mcp` address and choose OAuth. ChatGPT's callback
(`https://chatgpt.com/connector_platform_oauth_redirect`) is allowed by default; check it against
ChatGPT's current documentation.

If an app cannot register itself (or you turned registration off with `--no-registration`), add it
under Access → Remote AI connections → Add an app by hand, with its exact callback address, and give the app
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
asks for no scopes, the dashboard offers all three with only `sessions:read` ticked.

## Seeing and taking back connections

Access → Remote AI connections lists the items below. This is what it looks like with one app
connected and another asking, waiting for you to compare its code and approve:

![Access, Remote AI connections: a request waiting for approval, and one connection](images/access-remote.png)

It lists:

- **Connections**: each app you approved, the host it goes back to, its scopes, when it was approved
  and last used. Take back stops it at once (its access and refresh tokens are refused from the
  next call).
- **Apps registered**: remove one to take back all its connections too.
- **AI app tokens allowed remotely**.
- **Requests waiting** while a window is open, with their codes.
- **Recent remote calls**: every call made with valid credentials (who, which tool, when, from which
  address, and how it went), every approval decision, registration and token request; and, apart,
  per-minute counts of requests refused without valid credentials (kept a week). What a connection changed also appears in the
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
  "trustProxy": false,
  "allowedRedirectUris": [
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect"
  ],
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
| `trustProxy` | `false` | In proxy mode, also believe `X-Forwarded-Host`. (`X-Forwarded-For` and `-Proto` are always believed in proxy mode and never otherwise.) |
| `allowedRedirectUris` | the Claude and ChatGPT callbacks above | The exact callback addresses apps may be sent back to: https, a host name and a path, no port, query or fragment. Verify the defaults against the apps' current docs. |
| `registration` | `true` | Apps may register themselves (dynamic client registration), only while an approval window is open. Off: you add them under Access. |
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
the `remote` folder from the data folder. Remember to remove the DNS name or tunnel too.
