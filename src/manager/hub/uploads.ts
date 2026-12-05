// Pictures and files for AI sessions: saved on the session's device (in the folder the owner chose
// for the session or its device, else the worker's own) and put in its CLI's input line. A folder
// the owner chooses must be inside what its worker reported (its approved folders or its uploads
// folder); only paths a worker returned for a session are ever pasted into that session.
import type { DeviceInfo, SessionInfo } from '../../shared/protocol/index.ts';
import { MAX_UPLOAD_BYTES, isTerminal, sanitizeFileName } from '../../shared/protocol/index.ts';
import { promptText } from '../text/prompttext.ts';
import type { Asking } from './asking.ts';
import type { HubContext } from './context.ts';
import { HubError, fields } from './errors.ts';
import type { StateParts } from './state.ts';

/** Paths kept per session that may be pasted into its input line. */
const KEEP_PATHS = 50;
const MAX_PICTURE_BASE64 = 20_500_000;

const parts = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').split('/');

/** Whether `folder` is `base` or inside it (case-insensitive on Windows; no `..`). */
export function within(folder: string, base: string, windows: boolean): boolean {
  const f = parts(folder);
  const b = parts(base);
  if (f.includes('..') || f.includes('.')) return false;
  const same = (x: string, y: string) => (windows ? x.toLowerCase() === y.toLowerCase() : x === y);
  return f.length >= b.length && b.every((part, i) => same(part, f[i]!));
}

export class Uploads {
  private ctx: HubContext;
  private parts: StateParts;
  private asking: Asking;
  private saved = new Map<string, string[]>();

  constructor(ctx: HubContext, state: StateParts, asking: Asking) {
    this.ctx = ctx;
    this.parts = state;
    this.asking = asking;
    ctx.onDrop.push(id => this.saved.delete(id));
  }

  /** A folder as given for a device: inside its approved folders or its uploads folder; undefined for none. */
  private folderText(value: unknown, device: DeviceInfo): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') throw new HubError('A folder is given as its path');
    const folder = value.trim();
    if (!folder) return undefined;
    if (folder.length > 1_000 || /[\0\r\n]/.test(folder)) throw new HubError('That is not a folder');
    const windows = device.platform === 'win32';
    const bases = [...device.roots, ...(device.uploadFolder ? [device.uploadFolder] : [])];
    if (!bases.some(b => within(folder, b, windows))) {
      throw new HubError(`Choose a folder inside ${device.name}'s approved folders${device.uploadFolder ? ' or its uploads folder' : ''}.`);
    }
    return folder;
  }

  private device(deviceId: string): DeviceInfo {
    const device = this.ctx.device(deviceId);
    if (!device) throw new HubError('Unknown device', 404);
    if (!device.uploadFolders) throw new HubError(`The app on ${device.name} needs an update before its folder for pictures and files can be chosen here.`, 409);
    return device;
  }

  setDeviceFolder(deviceId: string, value: unknown): string | undefined {
    const device = this.device(deviceId);
    const folder = this.folderText(value, device);
    const kept = this.parts.deviceUploads();
    if (folder) kept[device.id] = folder;
    else delete kept[device.id];
    this.ctx.store.settings.set('uploadFolders', JSON.stringify(kept));
    this.ctx.changes.part('devices');
    return folder;
  }

  setSessionFolder(sessionId: string, value: unknown): SessionInfo {
    const session = this.ctx.session(sessionId);
    if (isTerminal(session.provider) || session.external) throw new HubError('Pictures and files go to an AI session the app runs.', 409);
    const folder = this.folderText(value, this.device(session.deviceId));
    if (folder) this.ctx.uploadsTo.set(session.id, folder);
    else this.ctx.uploadsTo.delete(session.id);
    this.ctx.store.sessions.setUploads(session.id, folder);
    this.ctx.refresh(session.id);
    return this.ctx.sessions.get(session.id)!;
  }

  /** The device's uploads folder as the owner chose it, where its worker takes that. */
  deviceFolder(deviceId: string): string | undefined {
    return this.ctx.device(deviceId)?.uploadFolders ? this.parts.deviceUploads()[deviceId] : undefined;
  }

  /** Saves a picture or (kind 'file') any file, base64, on the session's device; returns its path there. */
  async add(sessionId: string, body: unknown): Promise<string> {
    const { name, data, kind = 'picture' } = fields(body);
    if (kind !== 'picture' && kind !== 'file') throw new HubError('kind is picture or file');
    const session = this.ctx.controllable(sessionId);
    if (isTerminal(session.provider)) throw new HubError(`${kind === 'picture' ? 'Pictures' : 'Files'} can only be given to an AI session.`, 409);
    if (typeof name !== 'string' || !name.trim() || typeof data !== 'string' || !data) throw new HubError(`A ${kind} needs a name and its data`);
    if (kind === 'picture' && data.length > MAX_PICTURE_BASE64) throw new HubError('The picture is larger than 15 MB', 413);
    if (kind === 'file' && data.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4) throw new HubError(`The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`, 413);
    const device = this.ctx.device(session.deviceId);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline', 409);
    if (!device?.uploads) throw new HubError(`The app on ${device?.name ?? 'that device'} is too old to take pictures. Update it there.`, 409);
    if (kind === 'file' && !device.attachFiles) throw new HubError(`The app on ${device.name} takes pictures only. Update it there to give it other files.`, 409);
    const folder = device.uploadFolders ? this.ctx.uploadsTo.get(sessionId) ?? this.parts.deviceUploads()[session.deviceId] : undefined;
    const reply = await this.ctx.ask(session.deviceId, {
      type: 'file', sessionId, name: sanitizeFileName(name.trim()), data, ...(kind === 'file' ? { kind } : {}), ...(folder ? { folder } : {}),
    });
    if (!reply.file) throw new HubError(`The device did not save the ${kind}`, 502);
    const kept = this.saved.get(sessionId) ?? [];
    kept.push(reply.file);
    this.saved.set(sessionId, kept.slice(-KEEP_PATHS));
    return reply.file;
  }

  /**
   * Puts the paths of pictures or files just saved for a running AI session in its CLI's input
   * line, as a paste, without sending them. Not while its screen asks for a key (a paste could
   * answer it), and only paths its worker returned for this session.
   */
  placeInInput(sessionId: string, body: unknown): { placed: boolean; why?: string } {
    const session = this.ctx.controllable(sessionId);
    const { paths } = fields(body);
    if (!Array.isArray(paths) || !paths.length || paths.length > 20 || paths.some(p => typeof p !== 'string')) throw new HubError('paths is a list of up to 20 paths');
    if (isTerminal(session.provider)) throw new HubError('Only an AI session takes pictures and files.', 409);
    const saved = new Set(this.saved.get(sessionId) ?? []);
    if ((paths as string[]).some(p => !saved.has(p))) throw new HubError('Only pictures and files just given to this session can be put in its input line.');
    if (session.status !== 'running' || !this.ctx.online(session.deviceId)) return { placed: false, why: 'It is not running here now' };
    const asked = this.asking.waitsForKey(sessionId);
    if (asked) return { placed: false, why: `It is waiting for ${asked}` };
    this.ctx.send(session.deviceId, { type: 'input', sessionId, data: `\x1b[200~${promptText((paths as string[]).join(' ')).replace(/\n/g, ' ')} \x1b[201~` });
    return { placed: true };
  }
}
