// Refuses personal details (host names, addresses, private names) in what would be published.
//
// The denylist is never committed. It is read from, in order:
//   - the lines between `<!-- denylist:start -->` and `<!-- denylist:end -->` in CLAUDE.local.md
//     (gitignored; each maintainer keeps their own), and
//   - the SM_PRIVATE_DENYLIST environment variable (one entry per line; CI reads it from a secret).
// With no denylist at all the check passes with a notice, so contributors are never blocked.
//
// Usage:
//   node scripts/check-private.ts             every tracked file
//   node scripts/check-private.ts --staged    the staged version of each staged file (pre-commit)
//   node scripts/check-private.ts --message F the commit message in file F (commit-msg)
//   node scripts/check-private.ts --stdin     text on stdin (a PR body, release notes)
//   node scripts/check-private.ts --range A..B commit messages and author lines in a range (CI)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));

export function parseDenylist(markdown: string): string[] {
  const match = markdown.match(/<!--\s*denylist:start\s*-->([\s\S]*?)<!--\s*denylist:end\s*-->/);
  return splitEntries(match?.[1] ?? '');
}

function splitEntries(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
}

export function loadDenylist(env: NodeJS.ProcessEnv = process.env, dir = root): string[] {
  const entries = new Set<string>();
  const local = join(dir, 'CLAUDE.local.md');
  if (existsSync(local)) for (const e of parseDenylist(readFileSync(local, 'utf8'))) entries.add(e);
  if (env.SM_PRIVATE_DENYLIST) for (const e of splitEntries(env.SM_PRIVATE_DENYLIST)) entries.add(e);
  return [...entries];
}

export interface Hit {
  where: string;
  line: number;
  entry: string;
}

/** Every line of `text` that holds a denylisted entry (case-insensitive). The entry is reported, never the line. */
export function findHits(text: string, denylist: string[], where: string): Hit[] {
  const lowered = denylist.map(e => e.toLowerCase());
  const hits: Hit[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const l = line.toLowerCase();
    lowered.forEach((entry, j) => {
      if (l.includes(entry)) hits.push({ where, line: i + 1, entry: denylist[j]! });
    });
  });
  return hits;
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function isBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8000).includes(0);
}

function scanFiles(paths: string[], read: (path: string) => Buffer, denylist: string[]): Hit[] {
  const hits: Hit[] = [];
  for (const path of paths) {
    // The path itself can leak a name too.
    hits.push(...findHits(path, denylist, `${path} (file name)`));
    let content: Buffer;
    try {
      content = read(path);
    } catch {
      continue; // deleted in the index, or unreadable
    }
    if (isBinary(content)) continue;
    hits.push(...findHits(content.toString('utf8'), denylist, path));
  }
  return hits;
}

function main(argv: string[]): number {
  const denylist = loadDenylist();
  if (denylist.length === 0) {
    console.log('check-private: no denylist (CLAUDE.local.md or SM_PRIVATE_DENYLIST); skipped.');
    return 0;
  }
  const [mode, arg = ''] = argv;
  if ((mode === '--message' || mode === '--range') && !arg) {
    console.error(`check-private: ${mode} needs an argument.`);
    return 2;
  }
  let hits: Hit[];
  if (mode === '--staged') {
    const paths = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(Boolean);
    hits = scanFiles(paths, p => execFileSync('git', ['show', `:${p}`], { cwd: root, maxBuffer: 256 * 1024 * 1024 }), denylist);
  } else if (mode === '--message') {
    hits = findHits(readFileSync(arg, 'utf8'), denylist, 'commit message');
  } else if (mode === '--stdin') {
    hits = findHits(readFileSync(0, 'utf8'), denylist, 'stdin');
  } else if (mode === '--range') {
    hits = findHits(git('log', '--format=%an <%ae>%n%cn <%ce>%n%B', arg), denylist, `commits ${arg}`);
    hits.push(...findHits(git('log', '--format=', '--name-only', arg), denylist, `file names in ${arg}`));
  } else {
    const paths = git('ls-files', '-z').split('\0').filter(Boolean);
    hits = scanFiles(paths, p => readFileSync(join(root, p)), denylist);
  }
  if (hits.length === 0) {
    console.log(`check-private: clean (${denylist.length} entries checked).`);
    return 0;
  }
  console.error('check-private: personal details found. Remove them before committing or publishing:');
  for (const h of hits) console.error(`  ${h.where}:${h.line}  matches denylist entry #${denylist.indexOf(h.entry) + 1}`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
