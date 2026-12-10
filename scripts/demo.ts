// A manager with a made-up device, for working on the web app and for its end-to-end test: a real
// manager (port 7410 unless given, never 7400) serving web/dist, and a real worker's session code
// in the same process with a pretend CLI in place of a real one. The pretend CLI echoes what is
// typed, asks for an approval when a prompt says "ask", writes a document for the Docs tab when one
// says "doc", and writes a conversation (with a step) as Claude Code would, so Chat has something to
// show. With git installed, example-project is a repository with a change, for Repos and Files; the
// device has two made-up tmux terminals. Nothing outside a temporary folder is touched.
//
//   npm run build:web && node scripts/demo.ts [--port 7410]
//
// With --world it is the documentation's demo instead (scripts/demo-world/, used by npm run
// docs:screenshots): several invented computers, sessions in every state, a company with tasks, skills,
// tokens, a computer waiting to join and a cloud app asking to connect. SM_DEMO_BASE names the folder
// it works in (so no personal path shows) and SM_DEMO_PASSWORD sets the owner's password.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DeviceInfo, SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { Hub } from '../src/manager/hub/index.ts';
import { Hosts } from '../src/manager/auth/hosts.ts';
import { createManagerServer } from '../src/manager/server.ts';
import { Store } from '../src/manager/store/index.ts';
import { ManagerConnection } from '../src/worker/connection.ts';
import { createHandler } from '../src/worker/handlers.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import type { PtyOptions, PtyProcess, SpawnPty } from '../src/worker/sessions/pty.ts';
import { SessionToolsFiles } from '../src/worker/sessiontools.ts';
import { Repos } from '../src/worker/git/index.ts';
import { pretend } from './demo-world/ai.ts';
import { seedWorld } from './demo-world/index.ts';
import { makeRemote, startDemoRemote } from './demo-world/remote.ts';
import { makeRepos } from './demo-world/repos.ts';

const portArg = process.argv.indexOf('--port');
const port = Number(portArg > 0 ? process.argv[portArg + 1] : process.env.SM_PORT ?? 7410);
if (port === 7400) throw new Error('Port 7400 is the product default and may be in use by a live install: use another.');

const world = process.argv.includes('--world');
// With SM_DEMO_BASE it works in exactly that folder (so the paths it shows are short and the same each time).
const worldBase = world ? process.env.SM_DEMO_BASE : undefined;
if (worldBase) mkdirSync(worldBase, { recursive: true });
const base = realpathSync.native(worldBase ?? mkdtempSync(join(tmpdir(), 'sm-demo-')));
// Such a folder is emptied again when the demo stops, so it must be empty now or be one this made.
const marker = join(base, '.sm-demo');
if (worldBase) {
  if (readdirSync(base).some(name => name !== '.sm-demo') && !existsSync(marker)) throw new Error(`${base} is not empty, and not a folder the demo made: choose another SM_DEMO_BASE.`);
  writeFileSync(marker, 'Made by scripts/demo.ts --world; its contents are removed when it stops.\n');
}
const home = join(base, 'home');
const root = join(base, world ? 'work' : 'projects');
for (const dir of world ? [] : ['example-project', 'docs-site', join('example-project', 'web')]) mkdirSync(join(root, dir), { recursive: true });
mkdirSync(root, { recursive: true });
const worldNow = Date.now();
const token = () => randomBytes(24).toString('base64url');
const dashboardToken = process.env.SM_DEMO_TOKEN && process.env.SM_DEMO_TOKEN.length >= 24 ? process.env.SM_DEMO_TOKEN : token();
const workerToken = token();

/** The pretend CLI: what is typed comes back, and a prompt with "ask" in it waits for an approval. */
class DemoCli implements PtyProcess {
  pid = 4000 + Math.floor(Math.random() * 1000);
  private data: ((d: string) => void)[] = [];
  private exits: ((e: { exitCode: number }) => void)[] = [];
  private line = '';
  private asking = false;
  private turn = 0;
  private sessionId: string;
  private cwd: string;
  private docs: string | undefined;

  constructor(args: string[], options: PtyOptions) {
    this.cwd = options.cwd;
    this.docs = options.env.SM_DOCS;
    this.sessionId = args[args.indexOf('--session-id') + 1] ?? args[args.indexOf('--resume') + 1] ?? 'demo';
    // With Remote Control, it says where to follow it, as Claude Code does (a made-up address).
    const remote = args.includes('--remote-control') ? '/remote-control is active · Continue here, on your phone, or at https://claude.ai/code/session_01DemoRemoteControl0001\r\n' : '';
    setTimeout(() => this.out(remote + '\x1b[1mDemo CLI\x1b[0m: a pretend AI for trying the dashboard.\r\nType a prompt; one with "ask" in it asks for an approval.\r\n\r\n> '), 50);
  }

  private out(text: string): void { for (const l of this.data) l(text); }

  private record(role: 'user' | 'assistant', content: unknown[]): void {
    const dir = join(home, '.claude', 'projects', 'demo');
    mkdirSync(dir, { recursive: true });
    const uuid = randomBytes(8).toString('hex');
    appendFileSync(join(dir, `${this.sessionId}.jsonl`), `${JSON.stringify({ type: role, uuid, cwd: this.cwd, sessionId: this.sessionId, message: { role, content }, timestamp: new Date().toISOString() })}\n`);
  }

  private answer(prompt: string): void {
    this.turn++;
    const id = `toolu_demo_${this.turn}`;
    this.record('user', [{ type: 'text', text: prompt }]);
    this.record('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }]);
    this.record('user', [{ type: 'tool_result', tool_use_id: id, content: 'All 42 tests passed.' }]);
    this.record('assistant', [{ type: 'text', text: `Done with **${prompt.slice(0, 40)}**.\n\n- The tests pass\n- Nothing else changed\n\n\`\`\`ts\nexport const answer = ${this.turn};\n\`\`\`` }]);
    this.out(`\r\nWorking on: ${prompt}\r\nDone.\r\n\r\n> `);
  }

  write(data: string): void {
    if (this.asking) {
      if (/[1\r]/.test(data)) {
        this.asking = false;
        // A CLI draws its screen again once a question is answered.
        this.out('\x1b[2J\x1b[HApproved: it ran.\r\n\r\n> ');
      } else if (/[2\x1b]/.test(data)) {
        this.asking = false;
        this.out('\x1b[2J\x1b[HDeclined: tell it what to do instead.\r\n\r\n> ');
      }
      return;
    }
    for (const ch of data) {
      if (ch === '\r') {
        const prompt = this.line.trim();
        this.line = '';
        if (/\bask\b/i.test(prompt)) {
          this.asking = true;
          this.out(`\r\nIt wants to run: rm -rf build\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No, and tell it what to do differently (esc)\r\n`);
        } else if (prompt) {
          if (/\bdoc\b/i.test(prompt) && this.docs) {
            mkdirSync(this.docs, { recursive: true });
            writeFileSync(join(this.docs, `notes-${this.turn + 1}.md`), `# Notes\n\nWritten for: ${prompt}\n\n- One finding\n- Another\n`);
          }
          this.answer(prompt);
        } else {
          this.out('\r\n> ');
        }
      } else if (ch === '\x7f') {
        if (this.line) { this.line = this.line.slice(0, -1); this.out('\b \b'); }
      } else if (ch >= ' ') {
        this.line += ch;
        this.out(ch);
      }
    }
  }

  resize(): void {}
  kill(): void { for (const l of this.exits) l({ exitCode: 0 }); }
  onData(listener: (d: string) => void): void { this.data.push(listener); }
  onExit(listener: (e: { exitCode: number }) => void): void { this.exits.push(listener); }
}

const spawn: SpawnPty = (_file, args, options) => new DemoCli(typeof args === 'string' ? [args] : args, options);

// A repository with a commit and a change, where git is installed.
let repos: Repos | undefined;
if (world) {
  if (makeRepos(root, worldNow)) repos = new Repos([root], () => 'git');
} else try {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: join(root, 'example-project'), stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'example-project', 'README.md'), '# Example project\n');
  git('add', '.');
  git('-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'commit', '-q', '-m', 'Start');
  writeFileSync(join(root, 'example-project', 'README.md'), '# Example project\n\nA change not committed yet.\n');
  repos = new Repos([root], () => 'git');
} catch {
  // No git here: no repositories to show.
}
/** Made-up tmux sessions on the device, for the list of terminals. */
let tmux = [{ name: 'build', windows: 2, attached: false }, { name: 'logs', windows: 1, attached: true }];

const store = new Store(join(base, 'manager.db'));
const hub = new Hub(store);
// A pretend AI behind summaries and questions: it answers from the size of what it was sent, and calls no model.
hub.ai.use({
  available: true,
  backend: {
    name: 'claude-cli', model: world ? 'sonnet' : 'demo-model',
    complete: async r => {
      // Asked where repositories go: each one listed goes to a made-up company.
      if (world) return pretend(r);
      if (/keep their git repositories in order/.test(r.system ?? '')) {
        const repos = [...new Set(r.prompt.match(/demo-workstation:[^\s"]+/g) ?? [])];
        return JSON.stringify({ suggestions: repos.map(repo => ({ repo, company: 'Example Co', project: 'Website', why: 'a demo guess' })) });
      }
      return `Demo AI: this pretend answer was written from ${r.prompt.length} characters of data.`;
    },
  },
}, { minGapMs: 0 });
const remote = world ? makeRemote(hub) : undefined;
const { server, close } = createManagerServer(hub, { workerToken, dashboardToken, ...(remote ? { remote } : {}), ...(world ? { hosts: new Hosts(['manager.example.ts.net']) } : {}) });
await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
const actualPort = (server.address() as AddressInfo).port;

const clis = [
  { provider: 'claude' as const, path: join(base, 'bin', 'claude') },
  ...(world ? [{ provider: 'codex' as const, path: join(base, 'bin', 'codex') }, { provider: 'grok' as const, path: join(base, 'bin', 'grok') }] : []),
  { provider: 'tmux' as const, path: join(base, 'bin', 'tmux') },
];
let connection: ManagerConnection | undefined;
const send = (m: WorkerMessage) => { connection?.send(m); };
// Enrolled already, as if the owner had approved it under Access: it connects with its own token.
const saved: { sessions: SessionInfo[]; token?: string } = { sessions: [], token: hub.ctx.deviceTokens.issue('demo-workstation') };
const sessions = new SessionManager({
  deviceId: 'demo-workstation', roots: [root], clis, home, spawn, emit: send, docsRoot: join(base, 'docs'), docsPollMs: 1_000,
  store: { load: async () => saved.sessions, save: s => { saved.sessions = s; } },
  transcriptPollMs: 200, transcriptFindMs: 200, transcriptFindMaxMs: 2_000, outputFlushMs: 16, readyQuietMs: 200, readyMaxMs: 1_000, activityMs: 1_000,
});
const device: DeviceInfo = {
  id: 'demo-workstation', name: 'workstation', hostname: 'workstation', platform: world ? process.platform : 'linux', arch: 'x64', clis, roots: [root],
  ...(world ? { tailscaleIp: '100.64.0.12', chooseModel: true, forks: true } : {}),
  remoteControl: true, skillFiles: true, browse: true, browseFiles: true, uploads: true, attachFiles: true, uploadFolders: true, addDirs: true, toolSteps: true, fullChat: true, docs: true,
  ...(repos ? { repos: true, commits: true, sync: true, findFiles: true, createFiles: true, discardChanges: true, switchBranches: true, discardLeft: true, compareBranches: true, commitEmail: true } : {}),
};
const url = `ws://127.0.0.1:${actualPort}/worker`;
const handle = createHandler({
  home, roots: [root], uploadFolder: join(home, 'Downloads'), sessionTools: false, sessions, repos,
  tools: new SessionToolsFiles(join(base, 'data'), url), clis: () => clis, send, log: () => {}, checkNow: async () => {},
  enrolled: t => { saved.token = t; },
});
connection = new ManagerConnection({
  url, token: () => saved.token ?? workerToken, log: () => {}, minBackoffMs: 200, maxBackoffMs: 2_000,
  hello: async () => ({ type: 'hello', device, sessions: sessions.list(), heads: sessions.heads() }),
  onMessage: m => {
    // The made-up tmux sessions: listed, and ended.
    if (m.type === 'terminals') return send({ type: 'reply', requestId: m.requestId, ok: true, terminals: tmux });
    if (m.type === 'endTerminal') {
      tmux = tmux.filter(t => t.name !== m.name);
      return send({ type: 'reply', requestId: m.requestId, ok: true });
    }
    return handle(m);
  },
  snapshot: id => sessions.snapshot(id),
});
connection.start();

let remoteListener: { close: () => Promise<void> } | undefined;
if (world && remote) {
  await startDemoRemote(hub, remote, base).then(l => { remoteListener = l; });
  await seedWorld({ hub, url: `http://127.0.0.1:${actualPort}`, dashboardToken, now: worldNow, realDeviceId: 'demo-workstation', root, ...(process.env.SM_DEMO_PASSWORD ? { password: process.env.SM_DEMO_PASSWORD } : {}) });
}
console.log(`Demo manager on http://127.0.0.1:${actualPort}  (sign in with: ${dashboardToken})`);
console.log(`Ready: ${JSON.stringify({ port: actualPort, now: worldNow })}`);

const stop = async () => {
  connection?.stop();
  sessions.shutdown();
  await remoteListener?.close();
  await close();
  hub.close();
  if (worldBase) for (const name of readdirSync(base)) rmSync(join(base, name), { recursive: true, force: true });
  else rmSync(base, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
