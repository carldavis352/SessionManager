// The terminal a CLI runs in. node-pty is optional: a device without it builds still connects and
// does everything but run sessions. Tests inject a fake factory.

export interface PtyProcess {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (e: { exitCode: number }) => void): unknown;
}

export interface PtyOptions {
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
}

/** args: a list, or (cmd.exe on Windows) the command line after the program, passed as it is. */
export type SpawnPty = (file: string, args: string[] | string, options: PtyOptions) => PtyProcess;

/** node-pty's spawn, or one that refuses with the reason it could not be loaded. */
export async function loadPty(): Promise<{ spawn: SpawnPty; problem?: string }> {
  try {
    const pty = await import('node-pty');
    return { spawn: (file, args, options) => pty.spawn(file, args, { name: 'xterm-256color', ...options }) };
  } catch (e) {
    const problem = `node-pty could not be loaded (${(e as Error).message}). ` +
      'On Linux install python3, make and g++, then run npm install again.';
    return { spawn: () => { throw new Error(problem); }, problem };
  }
}
