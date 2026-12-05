// `session-manager mcp doctor`: whether the session tools can work here. Node, the tools' script,
// the manager answering and taking the token, the tools themselves started as an app starts them,
// and which apps on this computer have them.
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { childEnv } from '../shared/executables.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import { CLIENT_LABELS, CLIENTS, PROJECT_SCOPED, SERVER, claudeProjectKey, configFiles, hasServer } from './clients.ts';
import type { CliContext } from './context.ts';
import type { Connection } from './connect.ts';
import { check, connection, dataEnv, tokenKind } from './connect.ts';

/** Starts the tools as an app would and asks them for their list and the devices. */
export function tryTools(ctx: CliContext, env: Record<string, string>, timeoutMs = 20_000): Promise<{ tools: number; devices: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ctx.node, [ctx.tools], { env: { ...childEnv(), ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let tools = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no answer within ${timeoutMs / 1000} s${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`)); }, timeoutMs);
    child.stderr.on('data', d => { stderr += String(d); });
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('exit', code => { clearTimeout(timer); if (code) reject(new Error(`they stopped (exit code ${code}): ${stderr.trim().slice(0, 300)}`)); });
    createInterface({ input: child.stdout }).on('line', line => {
      let reply: any;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply.id === 2) tools = reply.result?.tools?.length ?? 0;
      if (reply.id === 3) {
        clearTimeout(timer);
        child.stdin.end();
        const text = String(reply.result?.content?.[0]?.text ?? '');
        if (reply.result?.isError) reject(new Error(text));
        else resolve({ tools, devices: text.split('\n')[0] ?? '' });
      }
    });
    const send = (id: number, method: string, params: unknown) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'session-manager doctor', version: '1' } });
    send(2, 'tools/list', {});
    send(3, 'tools/call', { name: 'list_devices', arguments: {} });
  });
}

/** Hermes's settings folder: HERMES_HOME, else where it installs itself. */
const hermesHome = (ctx: CliContext) => ctx.env.HERMES_HOME
  || (ctx.platform === 'win32' ? join(ctx.env.LOCALAPPDATA || join(ctx.home, 'AppData', 'Local'), 'hermes') : join(ctx.home, '.hermes'));

/** The apps on this computer whose settings have the session tools, with where. */
export async function configuredApps(ctx: CliContext): Promise<string[]> {
  const lines: string[] = [];
  for (const client of CLIENTS) {
    if (client === 'hermes') {
      const file = join(hermesHome(ctx), 'config.yaml');
      const has = await readFile(file, 'utf8').then(t => new RegExp(`^mcp_servers:[\\s\\S]*?^\\s+${SERVER}:`, 'm').test(t), () => false);
      if (has) lines.push(`${CLIENT_LABELS[client]}: ${file}`);
      continue;
    }
    for (const file of await configFiles(ctx, client, 'user', false)) {
      if (await hasServer(file)) lines.push(`${CLIENT_LABELS[client]}: ${file}`);
    }
    if (!PROJECT_SCOPED.includes(client)) continue;
    // For this folder only: Claude Code's under its projects in ~/.claude.json, Grok's in the folder.
    for (const file of await configFiles(ctx, client, 'project', false)) {
      const has = client === 'claude-code' ? await hasServer(file, claudeProjectKey(ctx)) : await hasServer(file);
      if (has) lines.push(`${CLIENT_LABELS[client]} (this folder): ${file}`);
    }
  }
  return lines;
}

export async function doctor(args: Args, ctx: CliContext): Promise<number> {
  let problems = 0;
  const ok = (line: string) => ctx.out(`ok       ${line}`);
  const bad = (line: string) => { problems++; ctx.out(`PROBLEM  ${line}`); };

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 24) ok(`Node ${process.versions.node} at ${ctx.node}`);
  else bad(`Node ${process.versions.node} is too old: the tools need Node 24 or later.`);
  if (await stat(ctx.tools).then(s => s.isFile(), () => false)) ok(`The tools: ${ctx.tools}`);
  else bad(`The tools' script is missing: ${ctx.tools}`);

  let conn: Connection | undefined;
  try {
    conn = await connection(args, ctx);
  } catch (e) {
    // A session's (or app's) token in a file, as the tools read it.
    const file = ctx.env.SM_TOKEN_FILE?.trim();
    const token = file ? await readFile(file, 'utf8').then(t => t.trim(), () => '') : '';
    if (!(e instanceof UsageError) || !token || !ctx.env.SM_URL) throw e;
    conn = { url: ctx.env.SM_URL.replace(/\/+$/, ''), token, urlFrom: 'SM_URL', tokenFrom: file! };
  }
  ok(`Manager address ${conn.url} (from ${conn.urlFrom}), token from ${conn.tokenFrom}`);
  try {
    ok(`The manager answers and takes the token: ${await check(ctx, conn)}`);
    const kind = await tokenKind(ctx, conn);
    ctx.out(kind === 'owner'
      ? 'note     That is the owner\'s token (the dashboard token): `mcp install` makes an AI app token from it for each app.'
      : 'ok       An AI app (or session) token: it reaches the session tools and nothing of the owner\'s.');
  } catch (e) {
    bad((e as Error).message);
  }
  if (!problems) {
    try {
      const env = { SM_URL: conn.url, SM_TOKEN: conn.token, SM_CLIENT: 'session-manager doctor', SM_DATA_DIR: dataEnv(ctx).SM_DATA_DIR! };
      const tried = await tryTools(ctx, env);
      ok(`The tools start and answer: ${tried.tools} tools; list_devices: "${tried.devices}"`);
    } catch (e) {
      bad(`The tools did not work when started here: ${(e as Error).message}`);
    }
  }
  const apps = await configuredApps(ctx);
  ctx.out(apps.length ? `Apps with the session tools here:\n${apps.map(a => `  ${a}`).join('\n')}` : 'No app on this account has the session tools yet: see `session-manager mcp install`.');
  return problems ? 1 : 0;
}
