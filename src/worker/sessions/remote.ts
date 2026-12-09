// Claude Code's Remote Control: a session the owner can also follow and answer at claude.ai/code and
// in the Claude app. It is turned on for one run with --remote-control [name]; the worker gives it
// again on every start and resume of a session that has it, and reads where it can be followed from
// what Claude shows ("/remote-control is active · Continue here, on your phone, or at https://…").
import type { CliInfo, RemoteControl } from '../../shared/protocol/index.ts';
import { isRemoteName } from '../../shared/protocol/index.ts';
import type { Provider } from '../cli/types.ts';
import { cliHealth } from '../health.ts';
import { isShim } from './shim.ts';

/** Remote Control as asked: only a name it can be given is kept. */
export function remoteControlOf(asked: RemoteControl | undefined): RemoteControl | undefined {
  if (!asked) return undefined;
  return isRemoteName(asked.name) ? { name: asked.name } : {};
}

/**
 * The arguments that turn Remote Control on, put before all the others (which start with an option,
 * so a name-less --remote-control never takes the next word as its name). The name is an argument of
 * its own, never through a shim that ends up in cmd.exe; there it goes without one (Claude names it).
 * `resuming`: a session that had it goes on without it where its CLI no longer can (rather than not
 * at all); a new one asked for it is refused.
 */
export function remoteArgs(provider: Provider, cli: CliInfo, remote: RemoteControl | undefined, resuming = false): string[] {
  if (!remote) return [];
  const why = !provider.remoteControl ? `${provider.name} has no Remote Control.`
    : cliHealth(cli.provider)?.remoteControl === false ? 'Claude Code on this device is too old for Remote Control. Update it there, then try again.' : undefined;
  if (why && resuming) return [];
  if (why || !provider.remoteControl) throw new Error(why);
  return provider.remoteControl(remote.name && isRemoteName(remote.name) && !isShim(cli.path) ? remote.name : undefined);
}

/** Where a session can be followed, as Claude writes it. */
const REMOTE_URL = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]{8,64}/;
/** Only the first of what a run shows is looked at: Claude says it as it starts. */
const LOOK_BYTES = 65_536;

/**
 * Finds the address in what a run shows, once. Cheap enough for the output path: a bounded look at
 * each piece (with the end of the one before, where the address can be cut), and none after it is
 * found or the run has shown more than its first screens.
 */
export class RemoteUrlWatch {
  private seen = 0;
  private carry = '';
  private done = false;

  /** The address, the first time it is seen in `data`. */
  feed(data: string): string | undefined {
    if (this.done) return undefined;
    this.seen += data.length;
    const text = this.carry + data;
    const found = REMOTE_URL.exec(text)?.[0];
    // An address at the very end may go on in the next piece.
    if (found && text.endsWith(found)) {
      this.carry = text.slice(-120);
      return undefined;
    }
    if (found || this.seen > LOOK_BYTES) this.done = true;
    this.carry = text.slice(-120);
    return found;
  }
}
