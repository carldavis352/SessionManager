// Windows's own programs (whoami, icacls, tasklist, PowerShell), always by their full path in the
// system folder: found by name on PATH they can be something else, such as Git Bash's GNU whoami,
// which takes other options and answers differently.
import path from 'node:path';

export type WindowsTool = 'whoami' | 'icacls' | 'tasklist' | 'powershell';

/** The Windows folder: %SystemRoot% when it is a whole path on a drive, else C:\Windows. */
export function systemRoot(env: Record<string, string | undefined> = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir;
  return root && /^[A-Za-z]:\\[^"%*?<>|]*$/.test(root) ? root.replace(/\\+$/, '') : 'C:\\Windows';
}

/** The full path of one of Windows's own programs. */
export function windowsTool(name: WindowsTool, env: Record<string, string | undefined> = process.env): string {
  const system32 = path.win32.join(systemRoot(env), 'System32');
  return name === 'powershell'
    ? path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : path.win32.join(system32, `${name}.exe`);
}
