// How the Claude CLI is run where no one is there to answer it (the manager's AI, the workers'
// commit messages): none of the account's customizations (CLAUDE.md, hooks, plugins, skills), no
// MCP servers, no slash commands, and anything not allowed outright is refused instead of asked.
export const CLAUDE_LOCKDOWN = ['--safe-mode', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--disable-slash-commands'];
