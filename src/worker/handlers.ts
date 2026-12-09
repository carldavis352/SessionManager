// What the worker does with each message from the manager. Messages arrive already checked
// (connection.ts); each request is answered with a reply carrying its requestId.
import type { CliInfo, ManagerMessage, WorkerMessage, WorkerReply } from '../shared/protocol/index.ts';
import { isTerminal } from '../shared/protocol/index.ts';
import { wholeChat } from './chat.ts';
import { providers } from './cli/index.ts';
import { setAgyMap } from './cli/agy.ts';
import type { ExternalSessions } from './discovery/index.ts';
import { browse } from './files/browse.ts';
import { listFolders } from './files/folders.ts';
import type { Repos } from './git/index.ts';
import { confinedUploads } from './files/uploads.ts';
import { Limiter } from './limits.ts';
import type { ReportedTranscripts } from './reported.ts';
import type { SessionManager } from './sessions/manager.ts';
import type { SessionToolsFiles } from './sessiontools.ts';
import { listSubagents, subagentChat } from './subagents.ts';
import { captureTmux, endTmuxSession, listTmuxSessions } from './tmux.ts';

export interface WorkerContext {
  home: string;
  roots: string[];
  uploadFolder: string;
  sessionTools: boolean;
  sessions: SessionManager;
  found?: ExternalSessions;
  tools: SessionToolsFiles;
  clis: () => CliInfo[];
  send: (message: WorkerMessage) => void;
  /** The owner's Check now: agy asked again, each CLI asked about itself, the device sent again. */
  checkNow: () => Promise<void>;
  /** The manager gave this device its own token (`enrolled`): kept, and used from the next connect. */
  enrolled?: (token: string, deviceId: string) => void;
  log: (line: string) => void;
  /** The conversations this worker reported: the only ones a request may name by path. */
  reported?: ReportedTranscripts;
  limiter?: Limiter;
  /** The git repositories in the approved folders; absent where git is not installed. */
  repos?: Repos;
}

/** Without git there are no repositories to show: the request is answered, plainly. */
export const NOT_YET = 'git is not installed on this device, so it has no repositories to show.';
const READ_ONLY = 'This session was started outside the app, so it can only be read.';

type Answer = Omit<WorkerReply, 'type' | 'requestId' | 'ok' | 'error'>;

export function createHandler(ctx: WorkerContext): (message: ManagerMessage) => void {
  const { sessions, found } = ctx;
  const limiter = ctx.limiter ?? new Limiter();
  let kind = '';
  /** Answers a request once its work is done; a few of each heavy kind at a time (limits.ts). */
  const answer = (requestId: string, work: () => Answer | Promise<Answer>) => {
    limiter.run(kind, work).then(
      result => ctx.send({ type: 'reply', requestId, ok: true, ...result }),
      e => ctx.send({ type: 'reply', requestId, ok: false, error: (e as Error).message }));
  };
  /** A conversation file the manager names: read only when this worker reported it (reported.ts). */
  const reported = (path: string) => {
    if (!ctx.reported?.has(path)) throw new Error('That conversation is not one this device has reported.');
    return path;
  };
  /** The folder the owner chose for uploads, when it is one the worker may write in (uploads.ts). */
  const uploadsTo = (given: string) => confinedUploads(given, { home: ctx.home, uploads: ctx.uploadFolder, roots: ctx.roots });
  /** A request about a session this worker runs: refused for one it only found running. */
  const own = (sessionId: string) => {
    if (found?.has(sessionId)) throw new Error(READ_ONLY);
  };
  const tmuxPath = () => ctx.clis().find(c => c.provider === 'tmux')?.path;
  /** Sessions being started with the tools, and their tokens: kept while the manager does not know them yet. */
  const starting = new Map<string, string>();

  return message => {
    kind = message.type;
    switch (message.type) {
      case 'input': return found?.has(message.sessionId) ? undefined : sessions.input(message.sessionId, message.data);
      case 'resize': return sessions.resize(message.sessionId, message.cols, message.rows);
      case 'redraw': return sessions.redraw(message.sessionId);
      case 'resend':
        if (found?.has(message.sessionId)) return found.resend(message.sessionId, message.messagesAfter ?? 0);
        return sessions.resend(message.sessionId, message.messagesAfter, message.snapshot === true);
      case 'start': {
        const { type: _type, requestId, id, tools, ...request } = message;
        return answer(requestId, async () => {
          // A session started with the tools (a role's) has its token before its CLI starts.
          const given = id && tools && ctx.sessionTools && !sessions.has(id) ? id : undefined;
          if (given) {
            starting.set(given, tools!);
            await ctx.tools.add(given, tools!).catch(e => ctx.log(`The session tools could not be given to a new session: ${(e as Error).message}`));
          }
          try {
            return { session: await sessions.start(request, id) };
          } catch (e) {
            if (given) await ctx.tools.remove(given).catch(() => {});
            // A skill's files put in its folder before it started: not left behind.
            if (id && !sessions.has(id)) await sessions.dropUnstarted(id).catch(() => {});
            throw e;
          } finally {
            if (given) starting.delete(given);
          }
        });
      }
      case 'prompt': return answer(message.requestId, async () => {
        own(message.sessionId);
        // Without a source it is from a tool, never taken as the owner's own typing.
        await sessions.prompt(message.sessionId, message.text, { source: message.source ?? 'tool' });
        return {};
      });
      case 'stop': return answer(message.requestId, () => { own(message.sessionId); return { session: sessions.stop(message.sessionId) }; });
      case 'resume': return answer(message.requestId, async () => { own(message.sessionId); return { session: await sessions.resume(message.sessionId, message.session, message.choice, message.remoteControl) }; });
      case 'forget': return answer(message.requestId, async () => { own(message.sessionId); await sessions.forget(message.sessionId); return {}; });
      case 'fork': return answer(message.requestId, async () => ({ forked: await sessions.fork(message) }));
      case 'takeover': return answer(message.requestId, async () => {
        const session = found?.get(message.sessionId);
        if (!found || !session) throw new Error('Unknown session');
        // Refused before closing anything if it could not be reopened here.
        await sessions.check({ provider: session.provider, cwd: session.cwd, resume: session.providerSessionId });
        const released = await found.release(message.sessionId, message.endOriginal);
        return { session: await sessions.start({ provider: released.provider, cwd: released.cwd, resume: released.providerSessionId, startedBy: message.startedBy }) };
      });
      case 'chat': return answer(message.requestId, async () => {
        // A session this worker no longer follows is read where the manager says it was kept, if
        // this worker reported it there and that is inside its CLI's own folder for conversations.
        let chat = (await sessions.wholeChat(message.sessionId)) ?? (await found?.wholeChat(message.sessionId));
        if (!chat && message.transcriptPath && !isTerminal(message.provider)) {
          chat = await wholeChat(providers[message.provider], ctx.home, {
            provider: message.provider, path: reported(message.transcriptPath), providerSessionId: message.providerSessionId,
          }, true);
        }
        if (!chat) throw new Error('Its conversation is not kept on this device.');
        return { chat };
      });
      case 'subagents': return answer(message.requestId, async () => {
        const source = { provider: providers[message.provider], home: ctx.home, transcriptPath: reported(message.transcriptPath) };
        if (!message.agentId) return { subagents: await listSubagents(source) };
        const { messages, cut } = await subagentChat(source, message.agentId);
        return { chat: messages, ...(cut ? { cut } : {}) };
      });
      case 'checkClis': return answer(message.requestId, async () => { await ctx.checkNow(); return {}; });
      case 'doc': return answer(message.requestId, async () => ({ doc: await sessions.readDoc(message.sessionId, message.path) }));
      case 'folders': return answer(message.requestId, async () => ({ folders: await listFolders(ctx.roots, message.path, message.query) }));
      case 'browse': return answer(message.requestId, async () => {
        // The owner's uploads folder for the device, where one is chosen and allowed, in place of this
        // worker's own; it is inside a place listed anyway, so nothing more becomes browsable.
        let uploads = ctx.uploadFolder;
        if (message.uploads) uploads = await uploadsTo(message.uploads).catch(() => ctx.uploadFolder);
        return { browse: await browse(ctx.roots, uploads, message.path, message.query, message.hidden === true) };
      });
      case 'file': return answer(message.requestId, async () => {
        if (found?.has(message.sessionId)) throw new Error('This session was started outside the app, so nothing can be sent to it.');
        const folder = message.folder ? await uploadsTo(message.folder) : undefined;

        return { file: await sessions.addUpload(message.sessionId, message.name, message.data, message.kind === 'file' ? 'file' : 'picture', folder) };
      });
      case 'terminals': return answer(message.requestId, async () => {
        const tmux = tmuxPath();
        // No tmux (Windows, or terminals off): nothing to choose from; every terminal is a new one.
        if (!tmux) return { terminals: [] };
        const open = new Set(sessions.list().filter(s => s.provider === 'tmux' && s.status === 'running').map(s => s.providerSessionId));
        return { terminals: (await listTmuxSessions(tmux)).map(t => ({ ...t, ...(open.has(t.name) ? { open: true } : {}) })) };
      });
      case 'endTerminal': return answer(message.requestId, async () => {
        const tmux = tmuxPath();
        if (!tmux) throw new Error('Terminals are not switched on for this device');
        await endTmuxSession(tmux, message.name);
        return {};
      });
      case 'capture': return answer(message.requestId, async () => {
        const session = sessions.list().find(s => s.id === message.sessionId);
        const tmux = tmuxPath();
        if (!tmux || session?.provider !== 'tmux' || !session.providerSessionId) throw new Error('That is not a tmux terminal on this device');
        return { text: await captureTmux(tmux, session.providerSessionId, message.lines) };
      });
      case 'repos': return answer(message.requestId, async () => {
        if (!ctx.repos) throw new Error(NOT_YET);
        return { repos: await ctx.repos.list(message.fresh === true) };
      });
      case 'repo': return answer(message.requestId, async () => {
        if (!ctx.repos) throw new Error(NOT_YET);
        return { repo: await ctx.repos.ask(message.path, message.ask) };
      });
      case 'enrolled': return ctx.enrolled?.(message.token, message.deviceId);
      case 'skillFiles': return answer(message.requestId, async () => {
        own(message.sessionId);
        if (message.drop) {
          await sessions.dropUnstarted(message.sessionId);
          return {};
        }
        const placed = await sessions.skillFiles(message.sessionId, message.skillId, message.hash, message.files);
        return placed.folder ? { skillFolder: placed.folder } : { missing: true };
      });
      case 'sessionTools':
        if (!ctx.sessionTools) return;
        return void ctx.tools.set({ ...message.tokens, ...Object.fromEntries(starting) }, id => sessions.has(id) || starting.has(id))
          .catch(e => ctx.log(`The session tools' tokens could not be kept: ${(e as Error).message}`));
      case 'readerMaps':
        if (setAgyMap(message.maps?.agy)) ctx.log('Reading agy conversations with a map the manager worked out after an agy update.');
        return;
      default: {
        // A message type this worker does not know (a newer manager): answered if it asks for an answer.
        const unknown = message as { type: string; requestId?: unknown };
        if (typeof unknown.requestId === 'string') ctx.send({ type: 'reply', requestId: unknown.requestId, ok: false, error: `Not supported by this worker: ${unknown.type}` });
      }
    }
  };
}
