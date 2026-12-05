// The tmux sessions on this device, for choosing one to open in the dashboard, ending one, and
// copying what one holds. Only names the app can use (isTmuxName, shared/protocol) ever reach tmux, as arguments.
import { execFile } from 'node:child_process';
import type { TmuxSession } from '../shared/protocol/index.ts';
import { isTmuxName } from '../shared/protocol/index.ts';

const FORMAT = '#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}';

/** Sessions whose names the app can use; others (with spaces, say) are left out. */
export function parseTmuxSessions(output: string): TmuxSession[] {
  return output.split('\n').flatMap(line => {
    const [name, windows, attached, created] = line.trimEnd().split('\t');
    if (!name || !isTmuxName(name)) return [];
    const seconds = Number(created);
    return [{
      name,
      windows: Number(windows) || 1,
      attached: Number(attached) > 0,
      ...(seconds > 0 ? { createdAt: new Date(seconds * 1000).toISOString() } : {}),
    }];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** Ends a tmux session and everything running in it. */
export function endTmuxSession(tmuxPath: string, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!isTmuxName(name)) return reject(new Error('That is not a tmux session name the app can use'));
    // "=" makes tmux take the name exactly; without it "work" would also match "work-2".
    execFile(tmuxPath, ['kill-session', '-t', `=${name}`], { timeout: 5_000, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const gone = /can't find session|no server running|no sessions/i.test(String(stderr));
      reject(new Error(gone ? `There is no tmux session named ${name}` : `tmux could not end ${name}: ${String(stderr).trim() || error.message}`));
    });
  });
}

/** What the session's current pane holds as plain text, with up to `lines` of its scrollback (wrapped lines joined). */
export function captureTmux(tmuxPath: string, name: string, lines = 2_000): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!isTmuxName(name)) return reject(new Error('That is not a tmux session name the app can use'));
    const back = Math.min(Math.max(Math.round(lines) || 2_000, 1), 20_000);
    execFile(tmuxPath, ['capture-pane', '-p', '-J', '-S', `-${back}`, '-t', `=${name}:`], { timeout: 5_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(`tmux could not read ${name}: ${String(stderr).trim() || error.message}`));
        resolve(stdout.replace(/\s+$/, ''));
      });
  });
}

export function listTmuxSessions(tmuxPath: string): Promise<TmuxSession[]> {
  return new Promise(resolve => {
    execFile(tmuxPath, ['list-sessions', '-F', FORMAT], { timeout: 5_000, windowsHide: true }, (error, stdout) => {
      // tmux exits with an error when no session exists yet: that is an empty list.
      resolve(error ? [] : parseTmuxSessions(stdout));
    });
  });
}
