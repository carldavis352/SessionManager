// Questions for a device: its folders (the picker), its files (the Explorer), its tmux sessions,
// its repositories, and its CLIs' health. Each is asked of its worker, which keeps to its approved
// folders; the manager checks the device can answer before asking.
import type { BrowseListing, CliCheckAnswer, FolderListing, PublishedVersions, RepoInfo, TailnetDevice, TmuxSession } from '../../shared/protocol/index.ts';
import { isTerminal, isTmuxName } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { StateParts } from './state.ts';
import type { Uploads } from './uploads.ts';

export class Devices {
  private ctx: HubContext;
  private parts: StateParts;
  private uploads: Uploads;
  private repoLists = new Map<string, { at: number; list: Promise<RepoInfo[]> }>();
  /** Told each time a device lists its repositories (the commit emails are set from it). */
  readonly onListed: ((deviceId: string, repos: RepoInfo[]) => void)[] = [];

  constructor(ctx: HubContext, parts: StateParts, uploads: Uploads) {
    this.ctx = ctx;
    this.parts = parts;
    this.uploads = uploads;
  }

  setTailnet(devices: TailnetDevice[]): void {
    if (JSON.stringify(devices) === JSON.stringify(this.parts.tailnet)) return;
    this.parts.tailnet = devices;
    this.ctx.changes.part('tailnet');
  }

  setPublished(published: PublishedVersions): void {
    if (!Object.keys(published.versions).length && this.parts.published) return;
    this.parts.published = published;
    this.ctx.changes.part('published');
  }

  private search(query: string | undefined): string | undefined {
    if (query !== undefined && query.length > 200) throw new HubError('Search is too long');
    return query?.trim() || undefined;
  }

  private path(path: string | undefined): string | undefined {
    if (path !== undefined && (path.length > 4096 || path.includes('\0'))) throw new HubError('That path is too long');
    return path || undefined;
  }

  /** The approved folders (no path), the folders inside one, or those matching a search. */
  async folders(deviceId: string, path?: string, query?: string): Promise<FolderListing> {
    const device = this.ctx.onlineDevice(deviceId);
    if (!device.browse) throw new HubError(`The app on ${device.name} is too old to list its folders. Update it there, or type the folder.`, 409);
    const reply = await this.ctx.ask(deviceId, { type: 'folders', path: this.path(path), query: this.search(query) });
    return reply.folders ?? { folders: [] };
  }

  /** For the Explorer: the places to look (approved folders, uploads folder), a folder's contents, or a search. */
  async files(deviceId: string, path?: string, query?: string, hidden = false): Promise<BrowseListing> {
    const device = this.ctx.onlineDevice(deviceId);
    if (!device.browseFiles) throw new HubError(`The app on ${device.name} is too old to list its files. Update it there.`, 409);
    const uploads = this.uploads.deviceFolder(deviceId);
    const reply = await this.ctx.ask(deviceId, {
      type: 'browse', path: this.path(path), query: this.search(query), ...(hidden ? { hidden: true } : {}), ...(uploads ? { uploads } : {}),
    });
    return reply.browse ?? { entries: [] };
  }

  /** The tmux sessions on a device that has terminals switched on. */
  async terminals(deviceId: string): Promise<TmuxSession[]> {
    const device = this.ctx.onlineDevice(deviceId);
    if (!device.clis.some(c => isTerminal(c.provider))) throw new HubError(`Terminals are not switched on for ${device.name}.`, 409);
    if (!device.clis.some(c => c.provider === 'tmux')) return [];
    return (await this.ctx.ask(deviceId, { type: 'terminals' })).terminals ?? [];
  }

  /** Ends a tmux session on a device, with whatever runs in it, and takes the app's terminals on it off the page. */
  async endTerminal(deviceId: string, name: string): Promise<void> {
    const device = this.ctx.onlineDevice(deviceId);
    if (!isTmuxName(name)) throw new HubError('That is not a terminal\'s name');
    if (!device.clis.some(c => c.provider === 'tmux')) throw new HubError(`Terminals are not switched on for ${device.name}.`, 409);
    const open = [...this.ctx.sessions.values()].filter(s => s.deviceId === deviceId && s.provider === 'tmux' && s.providerSessionId === name);
    await this.ctx.ask(deviceId, { type: 'endTerminal', name }).catch(e => {
      if (!open.length || !/no tmux session named/i.test((e as Error).message)) throw e;
    });
    for (const s of open) {
      await this.ctx.ask(deviceId, { type: 'stop', sessionId: s.id }).catch(() => {});
      await this.ctx.ask(deviceId, { type: 'forget', sessionId: s.id }).catch(() => {});
      this.ctx.dropSession(s.id);
    }
  }

  /** Check now: each device (or the one named) asks its AI CLIs about themselves again. */
  async checkClis(deviceId?: string): Promise<CliCheckAnswer> {
    const devices = [...this.ctx.devices.values()].map(d => d.info).filter(d => !deviceId || d.id === deviceId);
    if (deviceId && !devices.length) throw new HubError('Unknown device', 404);
    const checked: string[] = [];
    const notChecked: { device: string; why: string }[] = [];
    await Promise.all(devices.filter(d => d.clis.some(c => !isTerminal(c.provider))).map(async d => {
      if (!this.ctx.online(d.id)) return void notChecked.push({ device: d.name, why: 'offline' });
      if (!d.cliHealth) return void notChecked.push({ device: d.name, why: 'its app is too old to say' });
      try {
        await this.ctx.ask(d.id, { type: 'checkClis' }, 180_000);
        checked.push(d.name);
      } catch (e) {
        notChecked.push({ device: d.name, why: (e as Error).message });
      }
    }));
    return { checked, notChecked };
  }

  /** The git repositories in a device's approved folders; several asking at once share one answer. */
  repos(deviceId: string, fresh = false): Promise<RepoInfo[]> {
    const device = this.ctx.onlineDevice(deviceId);
    if (!device.repos) return Promise.reject(new HubError(`${device.name} cannot show repositories.`, 409));
    const cached = this.repoLists.get(deviceId);
    if (cached && !fresh && Date.now() - cached.at < 5_000) return cached.list;
    const list = this.ctx.ask(deviceId, { type: 'repos', ...(fresh ? { fresh: true } : {}) }).then(reply => reply.repos ?? []);
    this.repoLists.set(deviceId, { at: Date.now(), list });
    list.then(repos => { for (const listener of this.onListed) listener(deviceId, repos); },
      () => { if (this.repoLists.get(deviceId)?.list === list) this.repoLists.delete(deviceId); });
    return list;
  }

  /** Something changed in a device's repositories: the next list asks it again. */
  forgetRepos(deviceId: string): void {
    // Kept as the last list (for when it goes offline), but no longer fresh.
    const cached = this.repoLists.get(deviceId);
    if (cached) cached.at = 0;
  }

  /** The repositories a device listed last, without asking it (for one that is offline now). */
  lastRepos(deviceId: string): Promise<RepoInfo[]> {
    return (this.repoLists.get(deviceId)?.list ?? Promise.resolve([])).catch(() => []);
  }
}
