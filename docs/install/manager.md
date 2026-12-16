# Installing the manager

The manager is the dashboard, its API and its database. Run it on one computer that is always on:
a small cloud VM (Oracle Cloud's free tier works well), a home server or a Raspberry Pi. Every
computer that runs AI sessions connects to it. Set up [Tailscale](tailscale.md) first. The whole
setup, in order, is in the [installation overview](README.md).

In short, the steps on this page are:

1. Install the manager (the script, the Windows installer, or by hand).
2. Make it reachable on your Tailscale network.
3. Open the dashboard, sign in and set a password.
4. Add your computers with pairing codes.

It needs Node.js 24 or newer and about 200 MB of disk, more as conversations are kept.

## The quick way: the install script (Linux, Raspberry Pi, macOS)

```sh
curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
less install-session-manager.sh        # read it first
bash install-session-manager.sh manager
```

It installs the newest release (`--version v1.2.3` for another), checks for Node.js 24 (and says how
to get it), puts the app in `~/.session-manager/app`, builds
the dashboard, adds a `session-manager` command to `~/.local/bin`, runs `session-manager manager
init` (which asks for the port and names; press Enter for the defaults) and installs the service.
Give options after `manager` to skip the questions: `--port 7400 --public-names manager.example.ts.net --yes`.

## The quick way: Windows

Run `session-manager-setup-<version>.exe` from the project's Releases page, choose **Manager**, and
keep the port at 7400 unless something else uses it. The installer bundles Node.js. At the end a
window shows the dashboard token: copy it. It installs the manager as a scheduled task that starts
when you sign in, or, with **Start at boot**, as a Windows service.

## By hand

```sh
git clone https://github.com/carldavis352/SessionManager.git ~/.session-manager/app
cd ~/.session-manager/app
npm ci && npm run build:web && npm prune --omit=dev
node src/cli/main.ts manager init                      # writes ~/.session-manager/manager.json
node src/cli/main.ts service install --role manager    # or see below
```

`manager init` writes `manager.json` readable by your account only, with two fresh tokens, and
prints the next steps. Run again, it keeps the tokens and changes only what you give it; `--force`
makes new tokens (every computer then has to join again).

The service: on Linux run as root (`sudo node src/cli/main.ts service install --role manager`) it
is a system service that runs as the account sudo was run from and starts at boot; otherwise it is
a user service (run `sudo loginctl enable-linger $USER` once so it keeps running after you log
out). On macOS it is a LaunchAgent. `--dry-run` prints every file and command first and changes
nothing. To write the unit yourself, start from `deploy/systemd/session-manager.service`.

## Then

1. Make it reachable on the tailnet: the two `tailscale serve` lines `manager init` printed (see
   [Tailscale](tailscale.md)).
2. Open `http://manager.example.ts.net:7400` in a browser. Sign in with the dashboard token (the
   page asks for a "Dashboard token" until you set a password), and set a password under
   **Access**. The token keeps working there, for when the password is forgotten; keep it
   private, as anyone with it can run agents on your computers.

   ![The sign-in page](../images/sign-in.png)

3. Add computers: **Access → Computers → Add a computer**, or on the manager's computer
   `session-manager manager pair --name workstation`. Each shows a one-time code and the command
   that joins a computer; the command asks for the code. A code joins one computer new to the
   manager; for one it knows whose token was lost, use **Re-pair** next to it (or `manager pair
   --device <id>`). See [Windows](worker-windows.md), [Linux and Raspberry
   Pi](worker-linux.md) and [macOS](worker-macos.md).

![Access, Computers: adding a computer with a pairing code](../images/access-add-computer.png)

`session-manager doctor` checks the setup line by line.

## Behind a reverse proxy on another computer

`tailscale serve` (above) is a proxy on the manager's own computer, and needs nothing more. If
instead an HTTPS reverse proxy on **another** computer sits in front of the manager (Traefik,
nginx or Caddy on a home server, a Kubernetes ingress, a proxy VM), the browser reaches the proxy
over https and the proxy talks plain http to the manager. The manager only believes a proxy's
`X-Forwarded-Proto: https` (and `X-Forwarded-Host` and `X-Forwarded-For`) when it knows the proxy,
so until then it takes the page for an http one and refuses every sign-in with
`{"error":"Not from this page"}`.

List the proxy's address in `manager.json`, with the name browsers use in `publicNames`:

```json
{
  "host": "192.168.1.20",
  "publicNames": ["manager.example.com"],
  "trustedProxies": ["192.168.1.5"]
}
```

(or `SM_TRUSTED_PROXIES=192.168.1.5`, several separated by commas), and restart the manager.

- Give the proxy's own address where you can. A range (`"10.0.10.0/24"`) works, but every computer
  in it can then claim a browser came over https. Behind Docker or NAT the manager sees the
  gateway's address, and listing it believes everything behind it. Loopback (a proxy on this
  computer is believed already) and ranges wider than `/8` (IPv6: `/16`) are refused.
- The proxy must set `X-Forwarded-Proto` itself and pass the `Host` the browser used, or set
  `X-Forwarded-Host` to a name in `publicNames`. Traefik, nginx
  (`proxy_set_header X-Forwarded-Proto $scheme;`) and Caddy do.
- Limits on wrong passwords count each address separately. To count each browser rather than all
  of them as the proxy, also set `"trustProxy": true`, but only if the proxy **replaces** any
  `X-Forwarded-For` the browser sent rather than passing it on (nginx:
  `proxy_set_header X-Forwarded-For $remote_addr;`). Otherwise anyone could name a new address
  with each guess and never be slowed down.
- Keep the manager's port reachable only from the proxy (a firewall rule, or a network only they
  share).

## Upgrading

`session-manager update` says what to run for your copy. For a git copy:

```sh
cd ~/.session-manager/app && git pull --ff-only
npm ci && npm run build:web && npm prune --omit=dev
session-manager service restart --role manager
```

With the install script: `bash install-session-manager.sh update`. On Windows: run the newer
installer; it keeps your settings and how the manager starts, and asks nothing (so
`/VERYSILENT` works). An unattended first install takes `/TYPE=manager /PORT=7400`. Settings and
data stay in `~/.session-manager` throughout.

## Uninstalling

```sh
session-manager service uninstall --role manager
rm -rf ~/.session-manager/app                       # the app
rm -rf ~/.session-manager                           # only if you also want the settings and database gone
```

On Windows, uninstall **Session Manager** from Settings → Apps; it asks before deleting your data.

## Beside an existing install

To try a second manager on the same computer (a newer version, say), give it its own port, data
folder and service name:

```sh
session-manager manager init --port 7401 --https-port 7444 --data-dir ~/.session-manager-2
session-manager service install --role manager --data-dir ~/.session-manager-2 --name session-manager-2
sudo tailscale serve --bg --tcp=7401 tcp://127.0.0.1:7401
```

Every command takes `--data-dir` (or the `SM_DATA_DIR` environment variable) to work on that copy.
The first one is not touched.
