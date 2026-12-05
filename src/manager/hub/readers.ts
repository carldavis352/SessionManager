// How agy's conversations are read. agy keeps them in an undocumented format, read by a map
// (shared/transcripts/agyformat.ts). When an update moves things, a worker sends a sample of a
// conversation it cannot read; a new map is worked out here (by search, then by asking the AI),
// kept, and sent to every worker. A map is kept only if it reads the sample.
import type { ReaderStatus } from '../../shared/protocol/index.ts';
import { DEFAULT_AGY_MAP, asAgyMap, sameMap } from '../../shared/transcripts/agyformat.ts';
import type { AgyMap } from '../../shared/transcripts/agyformat.ts';
import { asAgySample } from '../../shared/transcripts/agysample.ts';
import type { AgySample } from '../../shared/transcripts/agysample.ts';
import { relearnAgyMap } from '../ai/agymap.ts';
import type { AI } from './ai.ts';
import type { HubContext } from './context.ts';
import type { StateParts } from './state.ts';
import type { WorkerLink } from './types.ts';

/** After a failed try, the same trouble is not tried again for this long. */
const RETRY_MS = 15 * 60_000;
/** After any try, a device's trouble is not worked on again for this long, unless its sample is materially different. */
const DEVICE_BACKOFF_MS = 60 * 60_000;

/** What makes one sample differ materially from another: the CLI's version, the steps' types and statuses, and how many prompts it recorded. */
export function sampleSignature(sample: AgySample): string {
  return `${sample.cliVersion ?? ''}|${sample.knownPrompts.length}|${[...new Set(sample.steps.map(s => `${s.type}.${s.status}`))].sort().join(',')}`;
}

export class Readers {
  private ctx: HubContext;
  private parts: StateParts;
  private ai: AI;
  private relearning?: Promise<void>;
  private tried = new Map<string, { at: number; signature: string }>();

  constructor(ctx: HubContext, parts: StateParts, ai: AI) {
    this.ctx = ctx;
    this.parts = parts;
    this.ai = ai;
  }

  /** The map workers should read agy's conversations with: the one worked out here last, else their own. */
  agyMap(): AgyMap {
    return asAgyMap(this.parts.readers().agy?.map) ?? DEFAULT_AGY_MAP;
  }

  sendMaps(link: WorkerLink): void {
    const map = asAgyMap(this.parts.readers().agy?.map);
    if (map) link.send({ type: 'readerMaps', maps: { agy: map } });
  }

  private set(map: AgyMap | undefined, status: ReaderStatus): void {
    const kept = this.parts.readers();
    const keep = map ?? asAgyMap(kept.agy?.map);
    this.ctx.store.settings.set('readers', JSON.stringify({ ...kept, agy: { ...(keep ? { map: keep } : {}), status } }));
    this.ctx.changes.part('readers');
  }

  /** A worker could not read an agy conversation with its map. Resolves when it has been dealt with (tests wait for it). */
  trouble(deviceId: string, raw: unknown): Promise<void> | undefined {
    const sample = asAgySample(raw);
    if (!sample) return undefined;
    const current = this.agyMap();
    // It read with an older map than the one here: it only needs this one.
    if (!sameMap(sample.map, current)) {
      const link = this.ctx.workers.get(deviceId);
      if (link) this.sendMaps(link);
      return undefined;
    }
    const status = this.parts.readers().agy?.status;
    // Tried lately and could not: the same sample would not go better.
    if (this.relearning || (status?.problemAt && Date.now() - Date.parse(status.problemAt) < RETRY_MS)) return undefined;
    const signature = sampleSignature(sample);
    const before = this.tried.get(deviceId);
    if (before && before.signature === signature && Date.now() - before.at < DEVICE_BACKOFF_MS) return undefined;
    this.tried.set(deviceId, { at: Date.now(), signature });
    this.relearning = this.relearn(sample, current, this.ctx.deviceName(deviceId))
      .catch(e => console.error('Working out how to read agy failed', e))
      .finally(() => { this.relearning = undefined; });
    return this.relearning;
  }

  private async relearn(sample: AgySample, current: AgyMap, from: string): Promise<void> {
    const { working: _working, ...kept } = this.parts.readers().agy?.status ?? {};
    this.set(undefined, { ...kept, working: true });
    console.log(`agy conversations on ${from} are not read as expected (${sample.reason}); working out a new map.`);
    const result = await relearnAgyMap(sample, current, this.ai.background());
    if ('problem' in result) {
      console.log(`Could not work out how to read agy's conversations: ${result.problem}`);
      const { learnedAt, by, cliVersion } = kept;
      this.set(undefined, { ...(learnedAt ? { learnedAt, by, cliVersion } : {}), problem: result.problem, problemAt: new Date().toISOString() });
      return;
    }
    this.set(result.map, { learnedAt: new Date().toISOString(), by: result.by, ...(result.map.cliVersion ? { cliVersion: result.map.cliVersion } : {}) });
    console.log(`Reading agy's conversations with a new map (found by ${result.by === 'claude' ? 'the AI' : 'search'}); sent to every worker.`);
    for (const link of this.ctx.workers.values()) this.sendMaps(link);
  }
}
