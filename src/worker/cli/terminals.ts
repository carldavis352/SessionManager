// Not AI CLIs: a command line on the device, offered only where its owner switched terminals on.
// tmux keeps it in a session named where the others have a conversation ID, so it outlives the
// worker; a PowerShell (Windows) lasts as long as the worker keeps it open.
import { randomUUID } from 'node:crypto';
import type { Provider } from './types.ts';

/** tmux session names the app creates or attaches to. tmux itself forbids '.' and ':'. */
export const tmuxName = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,39}$/;

export const tmux: Provider = {
  name: 'tmux',
  command: 'tmux',
  launch() {
    const name = `sm-${randomUUID().slice(0, 8)}`;
    return { args: this.resume(name), providerSessionId: name };
  },
  // -A attaches when the session exists and creates it otherwise.
  resume: name => ['new-session', '-A', '-s', name],
  transcriptRoot: () => '',
  findTranscript: async () => undefined,
  parse: () => null,
};

export const powershell: Provider = {
  name: 'powershell',
  command: 'powershell',
  launch: () => ({ args: ['-NoLogo'] }),
  resume: () => ['-NoLogo'],
  transcriptRoot: () => '',
  findTranscript: async () => undefined,
  parse: () => null,
};
