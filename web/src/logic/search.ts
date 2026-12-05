// The search above the session list: any part of a session's IDs (the app's, and its AI's), its
// name or its folder. In an ID only letters and digits count, so dashes and case do not matter.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { sessionName } from './sessions.ts';
import { aiNames } from './models.ts';

/** Where `query` is in `text`, as [from, to], or undefined. */
export function foundIn(text: string | undefined, query: string, id: boolean): [number, number] | undefined {
  if (!text || !query) return undefined;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at >= 0) return [at, at + query.length];
  const wanted = id ? query.toLowerCase().replace(/[^0-9a-z]/g, '') : '';
  if (!wanted) return undefined;
  const kept: number[] = [];
  for (let i = 0; i < text.length; i++) if (/[0-9a-z]/i.test(text[i]!)) kept.push(i);
  const j = kept.map(i => text[i]).join('').toLowerCase().indexOf(wanted);
  return j < 0 ? undefined : [kept[j]!, kept[j + wanted.length - 1]! + 1];
}

export interface IdFound {
  what: string;
  id: string;
  at: [number, number];
}

/** The IDs of a session the search is in, each with what it is and where the search is in it. */
export function idsFound(s: SessionInfo, query: string): IdFound[] {
  const ids: [string, string][] = [['App ID', s.id]];
  if (s.providerSessionId && s.providerSessionId !== s.id) {
    const ai = aiNames[s.provider];
    ids.unshift([ai ? `${ai} ID` : `${s.provider} name`, s.providerSessionId]);
  }
  return ids.flatMap(([what, id]) => {
    const at = foundIn(id, query, true);
    return at ? [{ what, id, at }] : [];
  });
}

export const nameFound = (s: SessionInfo, query: string): boolean =>
  [sessionName(s), s.cwd].some(text => foundIn(text, query, false) !== undefined);
