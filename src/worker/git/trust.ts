// Repositories whose own git config names programs for git to run. git takes a repository's own
// config as it is, so a filter, a textconv or diff driver, an ssh command, a hooks folder, an
// fsmonitor, a credential helper or an included file set there would run (or be read) on the
// device just from looking at it. Such a repository is listed, with what it sets, but nothing else
// is done in it until the owner trusts it from the dashboard; the trust is for exactly those
// settings (a change to them asks again) and is kept on the device.
import { createHash } from 'node:crypto';
import { readJson, writeJsonAtomic } from '../../shared/files.ts';
import { run } from './run.ts';

/** Settings in a repository's own config that make git run a program or read another file. */
const RISKY = [
  /^filter\./, /^diff\.external$/, /^diff\..+\.(textconv|command)$/, /^merge\..+\.driver$/,
  /^core\.(sshcommand|hookspath|fsmonitor|gitproxy|askpass|alternaterefscommand)$/,
  /^uploadpack\./, /^protocol\..*allow$/, /^include\./, /^includeif\./, /^credential\./,
  /^gpg\.(.+\.)?program$/, /^remote\..+\.(uploadpack|receivepack|vcs)$/,
];

const isRisky = (key: string) => RISKY.some(re => re.test(key));

/** What a repository's own config sets that is risky: "key=value", sorted; none for an ordinary one. */
export async function riskySettings(git: string, repo: string): Promise<string[]> {
  // git config reads files; it runs nothing. Included files are read too, and the include is itself risky.
  const out = (await run(git, repo, ['config', '--list', '--show-scope', '--includes', '-z'])).toString('utf8');
  const tokens = out.split('\0');
  const found: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const scope = tokens[i];
    const entry = tokens[i + 1]!;
    if (scope !== 'local' && scope !== 'worktree') continue;
    const at = entry.indexOf('\n');
    const key = (at < 0 ? entry : entry.slice(0, at)).toLowerCase();
    if (isRisky(key)) found.push(at < 0 ? key : `${key}=${entry.slice(at + 1)}`);
  }
  return [...new Set(found)].sort();
}

/** Names those settings exactly: trusting it trusts these and no others. */
export const trustId = (settings: string[]): string => createHash('sha256').update(settings.join('\0')).digest('hex').slice(0, 24);

/** The keys alone, for the page (values can name paths on the device). */
export const settingKeys = (settings: string[]): string[] => [...new Set(settings.map(s => s.split('=')[0]!))];

/** Which repositories (by real path) the owner trusted, and for which settings. Kept in a file when given one. */
export class RepoTrust {
  private file?: string;
  private trusted?: Promise<Map<string, string>>;

  constructor(file?: string) {
    this.file = file;
  }

  private load(): Promise<Map<string, string>> {
    this.trusted ??= (this.file ? readJson(this.file) : Promise.resolve(undefined)).then(value => {
      const map = new Map<string, string>();
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [path, id] of Object.entries(value)) if (typeof id === 'string' && /^[0-9a-f]{24}$/.test(id)) map.set(path, id);
      }
      return map;
    }, () => new Map<string, string>());
    return this.trusted;
  }

  async has(repo: string, id: string): Promise<boolean> {
    return (await this.load()).get(repo) === id;
  }

  async trust(repo: string, id: string): Promise<void> {
    const map = await this.load();
    map.set(repo, id);
    if (this.file) await writeJsonAtomic(this.file, Object.fromEntries(map));
  }
}

/** What stops git being run in a repository: its risky settings, when the owner has not trusted them. */
export async function untrusted(git: string, repo: string, trust: RepoTrust): Promise<{ id: string; keys: string[] } | undefined> {
  const settings = await riskySettings(git, repo);
  if (!settings.length) return undefined;
  const id = trustId(settings);
  return (await trust.has(repo, id)) ? undefined : { id, keys: settingKeys(settings) };
}
