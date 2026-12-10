// The files a skill brings: a skill folder the owner imports as a zip (SKILL.md beside its scripts,
// references and templates). The zip is read here, once, into a pending import the owner sees in
// the form (its SKILL.md fills the name, description and instructions); saving the skill keeps the
// files with it. Giving the skill to a session puts the files in that session's own folder on its
// device (the worker's skillfiles.ts) before it is told about them, with the folder's path.
//
// Only the owner adds files to a skill: they are things a session may open and run.
import { randomUUID } from 'node:crypto';
import type { SessionInfo, Skill, SkillFiles } from '../../shared/protocol/index.ts';
import { MAX_SKILL_FILES, MAX_SKILL_FILES_BYTES, MAX_SKILL_ZIP_BYTES, readSkillFile, skillFileProblem } from '../../shared/protocol/index.ts';
import { filesHash } from '../../shared/skillhash.ts';
import { MAX_SKILL_CHARS } from '../text/skilltext.ts';
import { ZipError, readZip } from '../text/zip.ts';
import type { HubContext } from './context.ts';
import { HubError, fields } from './errors.ts';

/** How long an import waits to be saved with a skill, and how many may wait at once. */
const PENDING_MS = 60 * 60 * 1000;
const MAX_PENDING = 4;
/** What zip tools add that is not part of the skill. */
const JUNK = /(?:^|\/)(?:__MACOSX\/.*|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const SKILL_MD = /^skill\.md$/i;

/** What an import of a zip gives the form. */
export interface Unpacked {
  /** The import's id, to save with the skill (`files` in its form). */
  files: string;
  paths: string[];
  bytes: number;
  name?: string;
  description?: string;
  /** SKILL.md's instructions (after its header). */
  body: string;
}

interface Pending {
  at: number;
  files: Map<string, Buffer>;
  info: SkillFiles;
}

/** Where a skill's files are for a session, or why they could not be put there. */
export type Placed = { folder: string } | { problem: string };

/** As a worker makes it again (shared). */
export { filesHash };

/**
 * The skill in a zip: its files, with the folder they were zipped in taken off when everything is
 * in one (my-skill/SKILL.md), and what tools add left out. SKILL.md must be at its top.
 */
export async function skillFromZip(zip: Buffer): Promise<{ files: Map<string, Buffer>; skillMd: string }> {
  let entries;
  try {
    entries = await readZip(zip, { files: MAX_SKILL_FILES, bytes: MAX_SKILL_FILES_BYTES });
  } catch (e) {
    if (e instanceof ZipError) throw new HubError(e.message);
    throw e;
  }
  entries = entries.filter(e => !JUNK.test(e.name));
  if (!entries.length) throw new HubError('That zip has no files');
  const top = entries[0]!.name.split('/')[0]!;
  const oneFolder = entries.every(e => e.name.startsWith(`${top}/`)) && entries.some(e => SKILL_MD.test(e.name.slice(top.length + 1)));
  const files = new Map<string, Buffer>();
  const seen = new Set<string>();
  for (const entry of entries) {
    const path = (oneFolder ? entry.name.slice(top.length + 1) : entry.name).normalize('NFC');
    if (path.toLowerCase() === '.skill-files') throw new HubError('In that zip: .skill-files is a name the app keeps for itself');
    const problem = skillFileProblem(path);
    if (problem) throw new HubError(`In that zip: ${problem}`);
    // Not twice on a system that does not tell case apart.
    if (seen.has(path.toLowerCase())) throw new HubError(`In that zip: ${path.slice(0, 120)} is there twice (as names differing only in case)`);
    seen.add(path.toLowerCase());
    files.set(path, entry.data);
  }
  for (const key of seen) {
    for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) {
      if (seen.has(key.slice(0, at))) throw new HubError(`In that zip: ${key.slice(0, at).slice(0, 120)} is both a file and a folder`);
    }
  }
  const md = [...files.keys()].find(p => SKILL_MD.test(p));
  if (!md) throw new HubError('That zip has no SKILL.md at its top: a skill folder has its instructions in SKILL.md');
  let skillMd: string;
  try {
    skillMd = new TextDecoder('utf-8', { fatal: true }).decode(files.get(md)!);
  } catch {
    throw new HubError('The SKILL.md in that zip is not text (UTF-8)');
  }
  if (skillMd.length > MAX_SKILL_CHARS + 2_000) throw new HubError(`The SKILL.md in that zip is too long for a skill (at most ${MAX_SKILL_CHARS.toLocaleString('en')} characters)`);
  return { files, skillMd };
}

export class SkillFilesStore {
  private ctx: HubContext;
  private pending = new Map<string, Pending>();

  constructor(ctx: HubContext) {
    this.ctx = ctx;
  }

  /** The owner's zip (base64), read and kept until the skill is saved with it. */
  async unpack(body: unknown): Promise<Unpacked> {
    const { data } = fields(body);
    if (typeof data !== 'string' || !data) throw new HubError('Send the zip file');
    if (data.length > Math.ceil(MAX_SKILL_ZIP_BYTES / 3) * 4 + 4) throw new HubError(`That zip is larger than ${MAX_SKILL_ZIP_BYTES / 1024 / 1024} MB`, 413);
    const { files, skillMd } = await skillFromZip(Buffer.from(data, 'base64'));
    const read = readSkillFile(skillMd);
    const paths = [...files.keys()].sort();
    const info: SkillFiles = { hash: filesHash(files), paths, bytes: [...files.values()].reduce((n, d) => n + d.length, 0) };
    this.prune();
    const id = randomUUID();
    this.pending.set(id, { at: Date.now(), files, info });
    return { files: id, paths, bytes: info.bytes, ...(read.name ? { name: read.name.slice(0, 80) } : {}),
      ...(read.description ? { description: read.description.slice(0, 1_000) } : {}), body: read.body.trim().slice(0, MAX_SKILL_CHARS) };
  }

  /** Imports past their time, and the oldest beyond the few kept. */
  private prune(): void {
    const now = Date.now();
    for (const [id, p] of this.pending) if (now - p.at > PENDING_MS) this.pending.delete(id);
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
  }

  /** The files of an import (its id), taken: they are saved with a skill once. */
  take(id: unknown): { info: SkillFiles; files: Map<string, Buffer> } {
    this.prune();
    const p = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (!p) throw new HubError('That zip was imported too long ago: import it again', 409);
    this.pending.delete(id as string);
    return { info: p.info, files: p.files };
  }

  /**
   * Puts the files of each of these skills that brings some in the session's folder on its device
   * (asking first whether they are there already). `sessionId` may be one about to start there.
   */
  async place(deviceId: string, sessionId: string, skills: Skill[]): Promise<Map<string, Placed>> {
    const placed = new Map<string, Placed>();
    const device = this.ctx.device(deviceId);
    for (const skill of skills) {
      if (!skill.files) continue;
      if (!device?.skillFiles) {
        placed.set(skill.id, { problem: `the app on ${device?.name ?? 'its computer'} needs an update to take a skill's files` });
        continue;
      }
      try {
        const request = { type: 'skillFiles' as const, sessionId, skillId: skill.id, hash: skill.files.hash };
        let reply = await this.ctx.ask(deviceId, request);
        if (!reply.skillFolder) {
          const files = [...this.ctx.store.skills.files(skill.id)].map(([path, data]) => ({ path, data: data.toString('base64') }));
          reply = await this.ctx.ask(deviceId, { ...request, files }, 60_000);
        }
        placed.set(skill.id, reply.skillFolder ? { folder: reply.skillFolder } : { problem: 'its computer did not say where it put them' });
      } catch (e) {
        placed.set(skill.id, { problem: (e as Error).message.slice(0, 300) });
      }
    }
    return placed;
  }

  /** The files put for a session that then did not start: taken away again (not waited for). */
  drop(deviceId: string, sessionId: string): void {
    if (!this.ctx.online(deviceId) || !this.ctx.device(deviceId)?.skillFiles) return;
    this.ctx.ask(deviceId, { type: 'skillFiles', sessionId, skillId: sessionId, hash: '0'.repeat(64), drop: true }).catch(() => {});
  }

  /** For a running session: as place, by the session. */
  forSession(session: SessionInfo, skills: Skill[]): Promise<Map<string, Placed>> {
    return this.place(session.deviceId, session.id, skills);
  }
}
