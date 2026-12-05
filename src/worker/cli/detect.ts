// Which CLIs are installed on this device, with the models each AI CLI offers. Looked at when the
// worker starts and every minute after (a CLI installed meanwhile becomes usable); asynchronous, so
// it never holds up terminal output.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { CliInfo, ProviderName } from '../../shared/protocol/index.ts';
import { isTerminal, providerNames } from '../../shared/protocol/index.ts';
import { dataDir as defaultDataDir } from '../../shared/config.ts';
import { findExecutable } from '../../shared/executables.ts';
import { cliModels } from '../models.ts';
import { windowsTool } from '../wintools.ts';

export type Find = (name: string) => Promise<string | undefined>;

/** A CLI on PATH; Windows PowerShell from the system folder, never whatever "powershell" PATH finds first. */
async function findTool(name: string, platform: string): Promise<string | undefined> {
  if (name !== 'powershell' || platform !== 'win32') return findExecutable(name);
  const own = windowsTool('powershell');
  return (await stat(own).then(s => s.isFile(), () => false)) ? own : undefined;
}

/** Whether a CLI is offered here at all: terminals only where the owner switched them on, tmux off Windows, PowerShell on it. */
function offered(name: ProviderName, terminals: boolean, platform: string): boolean {
  if (!isTerminal(name)) return true;
  // A PowerShell on Linux would not be kept alive by anything; Windows has no tmux.
  return terminals && (name === 'powershell') === (platform === 'win32');
}

/**
 * The CLIs found here. `terminals`: whether this device's owner has switched on plain command
 * lines from the dashboard. Each program is named as its provider ("claude", "tmux").
 */
export async function detectClis(
  terminals = false, platform: string = process.platform, home: string = homedir(), dataDir: string = defaultDataDir(),
  find: Find = name => findTool(name, platform),
): Promise<CliInfo[]> {
  const found = await Promise.all(providerNames.filter(name => offered(name, terminals, platform)).map(async name => {
    const path = await find(name);
    if (!path) return undefined;
    return { provider: name, path, ...(isTerminal(name) ? {} : await cliModels(name, home, dataDir)) } satisfies CliInfo;
  }));
  return found.filter((c): c is CliInfo => !!c);
}
