// Smaller duties: the claude.ai artifacts sessions mention, and a new map for reading agy's
// conversations when an update moved things (worked out by search here; by an AI in a later version).
import type { ArtifactList, ReaderStatus } from '../../shared/protocol/index.ts';
import { DEFAULT_AGY_MAP, asAgyMap, sameMap } from '../../shared/transcripts/agyformat.ts';
import type { AgyMap } from '../../shared/transcripts/agyformat.ts';
import { asAgySample, searchMap } from '../../shared/transcripts/agysample.ts';
import { findArtifacts } from '../text/artifacts.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { StateParts } from './state.ts';
import type { WorkerLink } from './types.ts';

export class Artifacts {
  private ctx: HubContext;

  constructor(ctx: HubContext) {
    this.ctx = ctx;
  }

  /** The artifact links in what a session just wrote: kept with it. Only messages that mention claude.ai are read. */
  onMessages(sessionId: string, afterSeq: number): void {
    let added = 0;
    for (const m of this.ctx.store.chat.messagesAfter(sessionId, afterSeq)) {
      if (m.text.includes('claude.ai/')) added += this.ctx.store.artifacts.add(sessionId, findArtifacts(m.text), m.timestamp ?? new Date().toISOString());
    }
    if (added) this.ctx.changes.part('artifacts');
  }

  list(): ArtifactList {
    const listedAt = this.ctx.store.settings.get('artifactsListedAt');
    return { artifacts: this.ctx.store.artifacts.list(), canList: false, ...(listedAt ? { listedAt } : {}) };
  }

  refresh(): Promise<ArtifactList> {
    return Promise.reject(new HubError('Reading the list on claude.ai is not available yet.', 503));
  }
}

const RETRY_MS = 15 * 60_000;

export class Readers {
  private ctx: HubContext;
  private parts: StateParts;

  constructor(ctx: HubContext, parts: StateParts) {
    this.ctx = ctx;
    this.parts = parts;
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

  /** A worker could not read an agy conversation with its map. */
  trouble(deviceId: string, raw: unknown): void {
    const sample = asAgySample(raw);
    if (!sample) return;
    const current = this.agyMap();
    if (!sameMap(sample.map, current)) {
      const link = this.ctx.workers.get(deviceId);
      if (link) this.sendMaps(link);
      return;
    }
    const status = this.parts.readers().agy?.status;
    if (status?.problemAt && Date.now() - Date.parse(status.problemAt) < RETRY_MS) return;
    const found = searchMap(sample, current);
    if (!found) {
      this.set(undefined, { problem: `agy ${sample.cliVersion ?? ''} keeps its conversations differently, and they cannot be read yet.`.replace('  ', ' '), problemAt: new Date().toISOString() });
      return;
    }
    const map = { ...found, ...(sample.cliVersion ? { cliVersion: sample.cliVersion } : {}) };
    this.set(map, { learnedAt: new Date().toISOString(), by: 'search', ...(sample.cliVersion ? { cliVersion: sample.cliVersion } : {}) });
    for (const link of this.ctx.workers.values()) this.sendMaps(link);
  }
}
