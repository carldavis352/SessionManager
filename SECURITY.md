# Security

## Reporting a vulnerability

Please report security problems privately through GitHub's
[private vulnerability reporting](../../security/advisories/new) for this repository, not in a
public issue. Include what you found, how to reproduce it, and what it lets an attacker do.
You should get an answer within a week.

## What the app protects

Session Manager can start programs and type into terminals on every computer that runs its
worker, as that computer's user. Anyone who can sign in to the dashboard, or who holds a token
with control rights, has that power. The design therefore:

- keeps the manager on a private network (Tailscale) by default, listening on `127.0.0.1`;
- uses separate tokens for workers, browsers, AI apps and individual sessions, each revocable,
  with the narrowest rights that work;
- confines sessions and file access to the folders each computer approves;
- keeps an optional internet-facing mode off unless you switch it on.

## Supported versions

Only the latest release gets security fixes.

## More

See the [user guide](docs/user-guide.md#access) for what each part of **Access** does, the
[session tools](docs/mcp.md#security-notes) for how AI apps are given access, and
[remote access](docs/remote-access.md) (experimental) for its threat model.
