# Tailscale

This is the first step of the [installation](README.md): do it before you install anything else.

Session Manager is meant to be reached only on your private network. [Tailscale](https://tailscale.com)
makes one out of your computers (a "tailnet") with no ports opened to the internet, and encrypts
everything between them. The manager and every worker should be on the same tailnet.

## 1. Join each computer

Install Tailscale on the manager's computer and on every computer that runs a worker, and sign in
to the same account:

- Windows and macOS: the app from <https://tailscale.com/download>.
- Linux and Raspberry Pi: `curl -fsSLo tailscale-install.sh https://tailscale.com/install.sh`,
  read it, `sh tailscale-install.sh`, then `sudo tailscale up`.

Turn on **MagicDNS** in the admin console (it is on by default for new tailnets), so each computer
has a name such as `manager.example.ts.net` besides its address (like `100.64.0.10`).

## 2. Make the manager reachable

The manager listens on `127.0.0.1:7400` by default, so nothing outside its computer can reach it
directly. `tailscale serve` passes the tailnet's connections on to it. Run on the manager's computer
(`session-manager manager init` prints these with your port):

```sh
sudo tailscale serve --bg --tcp=7400 tcp://127.0.0.1:7400       # http://manager.example.ts.net:7400
sudo tailscale serve --bg --https=7443 http://127.0.0.1:7400    # https://manager.example.ts.net:7443
```

- The first makes it `http://manager.example.ts.net:7400` (and `http://100.64.0.10:7400`) inside the
  tailnet. Plain http is fine there: Tailscale encrypts the traffic between computers.
- The second serves it over https with a certificate for the manager's tailnet name. Phones need
  https to install the dashboard as an app. It needs **HTTPS certificates** turned on for the
  tailnet; getting one puts that name in public certificate logs, though the address still answers
  only inside the tailnet. Open it by its full name (the certificate is for that name only).

`tailscale serve status` shows what is served; `sudo tailscale serve --tcp=7400 off` stops one.

## Which address to give

Workers and the pairing commands take the manager's address as the dashboard is opened:
`http://manager.example.ts.net:7400`, `https://manager.example.ts.net:7443` or
`http://100.64.0.10:7400`. A token is only ever sent over plain http to this computer or a tailnet
address (`100.64.0.0/10`, `*.ts.net`); anywhere else needs https. `worker join` goes further: plain
http must name a device that `tailscale status` on that computer lists, since a name that only looks
like a tailnet one is not encrypted. With https (port 7443 above) no such check is needed, and
`session-manager manager pair` prints that address when the manager is served so.

If browsers reach the manager by another name (your own DNS name for it, say), add that name to
`"publicNames"` in `manager.json` (or `manager init --public-names`): the manager refuses names it
does not know.

## Client addresses behind tailscale serve

Behind `tailscale serve` every connection reaches the manager from `127.0.0.1`. The manager does not
believe an `X-Forwarded-For` header unless `"trustProxy": true` is in `manager.json`, because
`tailscale serve --tcp` passes connections on without one, so any client could write its own. Set it
only when every way in is a proxy on this computer that sets the header itself. Without it, limits
on wrong passwords and pairing codes count all clients together; a right pairing code is still
taken, only more slowly while someone is guessing. The same setting decides it for a proxy on
another computer listed in `"trustedProxies"` ([Installing the
manager](manager.md#behind-a-reverse-proxy-on-another-computer)).

## Starting before Tailscale

Both parts are safe to start at boot, before Tailscale is connected: a worker keeps trying, and asks
Tailscale for the manager's address directly if the system still remembers "no such name" from
before Tailscale came up. A manager behind `tailscale serve` does not depend on Tailscale at all.
