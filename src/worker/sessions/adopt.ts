// Taking back a session the manager still knows after this worker lost its state file. What the
// manager says of it is data from the network: only a session with an ID this app gives (a UUID) is
// taken, and only where its conversation is in its CLI's own folder for them. Its folders are checked
// again when it starts (approvedFolder), like any other's.
import type { ProviderName, SessionInfo } from '../../shared/protocol/index.ts';
import { isAppSessionId, isTerminal } from '../../shared/protocol/index.ts';
import { confined } from '../../shared/transcripts/index.ts';
import type { Provider } from '../cli/types.ts';
import { isLocalPath } from '../files/roots.ts';

/** No more sessions than this are kept by a worker before one is taken back: the list stays bounded. */
export const MAX_SESSIONS = 500;

/**
 * The session as it is taken back: interrupted, without what belongs to a running process or to the
 * manager, and its conversation's place kept only when it is inside its CLI's folder for them.
 * Throws for a session that cannot be one of this app's.
 */
export async function adoptable(known: SessionInfo, providers: Record<ProviderName, Provider>, home: string, deviceId: string): Promise<SessionInfo> {
  if (!isAppSessionId(known.id)) throw new Error('That is not a session this app started.');
  const provider = providers[known.provider];
  if (!provider) throw new Error('Unknown session');
  const { pid: _pid, external: _external, movedTo: _movedTo, docs: _docs, asking: _asking, transcriptPath, ...rest } = known;
  const info: SessionInfo = { ...rest, deviceId, status: 'interrupted' };
  if (transcriptPath && !isTerminal(known.provider) && isLocalPath(transcriptPath)) {
    const root = provider.transcriptRoot(home);
    // Not there, or elsewhere: it starts without it, and its conversation is found again.
    const real = root ? await confined(root, transcriptPath).catch(() => undefined) : undefined;
    if (real) info.transcriptPath = real;
  }
  return info;
}
