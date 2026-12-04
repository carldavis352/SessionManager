# CLAUDE.md

@AGENTS.md

## Claude Code specifics

- `CLAUDE.local.md` (gitignored) may hold private context for this checkout: where a reference
  implementation lives and the personal-data denylist. Use it; never repeat its contents in
  tracked files, commits or pull requests.
- Commit trailer: `Co-Authored-By: Claude <model> <noreply@anthropic.com>` only. Do not add session
  links.
- Before `git push` or `gh pr create`, run `npm run check:private` and check the PR body with
  `node scripts/check-private.ts --stdin`.
- Dev servers: port 7410, `SM_DATA_DIR=~/.session-manager-dev`.
