# Contributing

Thanks for helping. Read [AGENTS.md](AGENTS.md) first: it describes the architecture, the
conventions and the rules every change follows (by people and AI agents alike).

## Setup

```sh
git clone https://github.com/carldavis352/SessionManager.git
cd SessionManager
npm install          # also points git at the hooks in .githooks
npm run typecheck
npm test
```

Requires Node.js 24 or later (26 recommended) and git.

## Making a change

1. Branch from `master`.
2. Keep files small and focused; add tests under `test/` (no real CLIs, network or personal
   files: use fakes and temp folders).
3. Commit with [conventional commits](https://www.conventionalcommits.org): `feat: …`,
   `fix: …`, `docs: …`. The commit type decides the next version number (see `docs/releasing.md`).
4. Open a pull request. CI runs the type check, tests, a secrets scan and a dependency audit.

## Documentation

The user guide, install guides and the PDF live in `docs/` and the README. Pictures are made, not
drawn by hand, from the demo manager's invented world (`scripts/demo.ts --world`):

```sh
npm run docs:screenshots   # retakes docs/images/*.png (dark mode, desktop and phone); needs a browser
npm run docs:check         # every relative link, image and #anchor must lead somewhere
npm run docs:pdf           # docs/dist/session-manager-guide.pdf, which a release attaches
```

If Playwright's own browser is not installed, set `SM_E2E_CHANNEL=msedge` (or `chrome`). Add what a
screen needs to `scripts/demo-world/`, with invented names only: the screenshot script refuses to take
a picture of a page that shows anything on your private list or your own account's name.

## Keep it free of personal details

This repository is public. Use invented names in tests, examples and screenshots
(`workstation`, `laptop`, `pi-kitchen`, `Acme Co`) and documentation addresses
(`100.64.0.10`, `manager.example.ts.net`). Your own configuration files are gitignored; copy
the examples in `config/`.

Maintainers can list their own private strings (host names, addresses) in a gitignored
`CLAUDE.local.md` between `<!-- denylist:start -->` and `<!-- denylist:end -->`; the git hooks
then refuse any commit that contains them. The list stays on their computer.
