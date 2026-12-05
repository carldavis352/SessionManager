// Fakes and small waits shared by the worker's tests: a terminal that records what is typed into it.
import type { PtyOptions, PtyProcess, SpawnPty } from '../src/worker/sessions/pty.ts';

export class FakePty implements PtyProcess {
  pid: number;
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  written: string[] = [];
  sizes: [number, number][] = [];
  killed = false;
  private dataListeners: ((data: string) => void)[] = [];
  private exitListeners: ((e: { exitCode: number }) => void)[] = [];

  constructor(file: string, args: string[], options: PtyOptions, pid: number) {
    this.file = file;
    this.args = args;
    this.cwd = options.cwd;
    this.env = options.env;
    this.pid = pid;
  }

  write(data: string): void { this.written.push(data); }
  resize(cols: number, rows: number): void { this.sizes.push([cols, rows]); }
  kill(): void {
    this.killed = true;
    this.exit(1);
  }
  onData(listener: (data: string) => void): void { this.dataListeners.push(listener); }
  onExit(listener: (e: { exitCode: number }) => void): void { this.exitListeners.push(listener); }

  output(data: string): void { for (const l of this.dataListeners) l(data); }
  exit(exitCode = 0): void { for (const l of this.exitListeners) l({ exitCode }); }
}

export function fakeSpawner(): { spawn: SpawnPty; ptys: FakePty[] } {
  const ptys: FakePty[] = [];
  const spawn: SpawnPty = (file, args, options) => {
    const pty = new FakePty(file, typeof args === 'string' ? [args] : args, options, 1000 + ptys.length);
    ptys.push(pty);
    return pty;
  };
  return { spawn, ptys };
}

export const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

// What lets Codex and Grok edit where they work, for an account with no settings of its own for it.
export const CODEX_EDITS = ['--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'];
export const grokEdits = (...folders: string[]): string[] => folders.flatMap(f => ['--allow', `Edit(${f.replaceAll('\\', '/')}/**)`]);
// Codex is started without its question whether to update.
export const CODEX_NO_UPDATE = ['-c', 'check_for_update_on_startup=false'];

export async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await wait(10);
  }
}
