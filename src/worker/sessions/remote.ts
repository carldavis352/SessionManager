// Claude Code's Remote Control: a session the owner can also follow and answer at claude.ai/code and
// in the Claude app. It is turned on for one run with --remote-control [name]; the worker gives it
// again on every start and resume of a session that has it, and reads where it can be followed from
// what Claude shows ("/remote-control is active · Continue here, on your phone, or at https://…").
// A Claude Code without it refuses the option and quits: it is then started again without it
// (runner.ts), the session keeping it for when Claude Code is updated.
import type { CliInfo, RemoteControl } from '../../shared/protocol/index.ts';
import { isRemoteName } from '../../shared/protocol/index.ts';
import type { Provider } from '../cli/types.ts';
import { cmdSafe, isShim, resolveCommand } from './shim.ts';

/** Remote Control as asked: only a name it can be given is kept. */
export function remoteControlOf(asked: RemoteControl | undefined): RemoteControl | undefined {
  if (!asked) return undefined;
  return isRemoteName(asked.name) ? { name: asked.name } : {};
}

/**
 * The arguments that turn Remote Control on, put before all the others (which start with an option,
 * so a name-less --remote-control never takes the next word as its name). The name is an argument of
 * its own; where the CLI can only be started through cmd.exe, it goes only when it holds nothing
 * cmd.exe would read (else without one: Claude names it).
 */
export async function remoteArgs(provider: Provider, cli: CliInfo, remote: RemoteControl | undefined): Promise<string[]> {
  if (!remote) return [];
  if (!provider.remoteControl) throw new Error(`${provider.name} has no Remote Control.`);
  const name = remote.name && isRemoteName(remote.name) ? remote.name : undefined;
  const viaCmd = !!name && isShim(cli.path) && (await resolveCommand(cli.path, [])).viaCmd;
  return provider.remoteControl(name && (!viaCmd || cmdSafe(name)) ? name : undefined);
}

/** Its arguments without Remote Control, when Claude Code said it does not know the option. */
export function withoutRemoteControl(output: string, args: string[]): string[] | undefined {
  const at = args.indexOf('--remote-control');
  if (at < 0 || !/unknown option\W+--remote-control/i.test(output)) return undefined;
  // The name, when one follows it (anything that is not an option).
  const named = at + 1 < args.length && !args[at + 1]!.startsWith('-');
  return [...args.slice(0, at), ...args.slice(at + (named ? 2 : 1))];
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
/** A hyperlink's target (OSC 8), kept as a word: it is never cut by the end of a line. */
const LINK = new RegExp(`${ESC}\\]8;[^;${BEL}${ESC}]*;([^${BEL}${ESC}]*)(?:${BEL}|${ESC}\\\\)`, 'g');
/** Other OSC sequences, colours and cursor moves (CSI), and any other escape. */
const OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g');
const CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g');
const LONE_ESC = new RegExp(`${ESC}.?`, 'g');

/** What a terminal shows as text, with hyperlinks' targets as words. */
const plain = (text: string) => text.replace(LINK, ' $1 ').replace(OSC, '').replace(CSI, '').replace(LONE_ESC, '');

/**
 * The address on Claude's own Remote Control line: after "remote-control is active", whole (a
 * session ID of its full length, followed by something that is not part of it), so a link the AI
 * writes elsewhere, or one cut where the line wraps, is not taken for it.
 */
const ON_ITS_LINE = /remote-control\s*is\s*active[\s\S]{0,400}?(https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]{20,64})(?![A-Za-z0-9])/i;
/** How much of a run's start is looked at (a resumed one redraws its conversation first). */
const LOOK_CHARS = 512 * 1024;
/** What is kept of the piece before, where an escape or the address can be cut. */
const CARRY = 2_000;

/**
 * Finds the address in what a run shows, once. Cheap enough for the output path: a bounded look at
 * each piece (with the end of the one before), and none after it is found or the run has shown more
 * than its first screens.
 */
export class RemoteUrlWatch {
  private seen = 0;
  private carry = '';
  private done = false;

  /** The address, the first time it is seen in `data`. */
  feed(data: string): string | undefined {
    if (this.done) return undefined;
    this.seen += data.length;
    const text = plain(this.carry + data);
    const found = ON_ITS_LINE.exec(text);
    this.carry = (this.carry + data).slice(-CARRY);
    // At the very end, it may go on in the next piece.
    if (found && found.index + found[0].length < text.length) {
      this.done = true;
      return found[1];
    }
    if (this.seen > LOOK_CHARS) this.done = true;
    return undefined;
  }
}
