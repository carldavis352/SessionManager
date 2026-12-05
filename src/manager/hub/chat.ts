// Reading a session: its messages and steps as kept, its whole conversation (read again on its
// device where it can be) as Markdown or in parts, its sub-agents, its documents, and its screen.
import type { ChatMessage, DocFile, ProviderName, SubagentInfo } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import { SCREEN_TAIL, plainScreen } from '../../shared/screen.ts';
import type { StoredStep } from '../store/index.ts';
import { chatFileName, chatMarkdown, chatParts } from '../text/chatexport.ts';
import type { ChatExport, ChatPart } from '../text/chatexport.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';

const CLI_NAMES: Partial<Record<ProviderName, string>> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes', agy: 'Antigravity' };

export class Chat {
  private ctx: HubContext;

  constructor(ctx: HubContext) {
    this.ctx = ctx;
  }

  messages(sessionId: string): ChatMessage[] {
    this.ctx.session(sessionId);
    // With each one's number (seq), so a reader can tell a message that grew from a new one.
    return this.ctx.store.chat.messagesAfter(sessionId, 0);
  }

  step(sessionId: string, stepId: string): StoredStep {
    this.ctx.session(sessionId);
    const step = stepId.length <= 200 ? this.ctx.store.chat.step(sessionId, stepId) : undefined;
    if (!step) throw new HubError('That step is no longer kept', 404);
    return step;
  }

  /** The last lines of its terminal as plain text. */
  screen(sessionId: string, lines = 40): string {
    this.ctx.session(sessionId);
    return plainScreen(this.ctx.terminals.get(sessionId)?.buffer.tail(SCREEN_TAIL) ?? '', lines);
  }

  /** The text a tmux terminal holds, scrollback included. */
  async terminalText(sessionId: string, lines?: number): Promise<string> {
    const session = this.ctx.controllable(sessionId);
    if (session.provider !== 'tmux') throw new HubError('Only a tmux terminal keeps its text on the device.', 409);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline', 409);
    const n = lines === undefined ? undefined : Math.max(1, Math.min(Math.floor(lines), 100_000));
    return (await this.ctx.ask(session.deviceId, { type: 'capture', sessionId, ...(n ? { lines: n } : {}) })).text ?? '';
  }

  /** The messages kept, each with the steps taken after it. */
  private kept(sessionId: string): ChatMessage[] {
    const messages = this.ctx.store.chat.messagesAfter(sessionId, 0).map(m => ({ ...m, steps: [] as NonNullable<ChatMessage['steps']> }));
    let i = 0;
    for (const step of this.ctx.store.chat.stepLines(sessionId)) {
      while (i + 1 < messages.length && messages[i + 1]!.seq <= step.afterSeq) i++;
      const { afterSeq: _a, detail: _d, ...line } = step;
      messages[i]?.steps.push(line);
    }
    return messages.map(({ seq: _seq, steps, ...m }) => (steps.length ? { ...m, steps } : m));
  }

  private async chatOf(sessionId: string, timeZone?: string): Promise<ChatExport> {
    const session = this.ctx.session(sessionId);
    if (isTerminal(session.provider)) throw new HubError('A terminal has no conversation to copy.', 409);
    const device = this.ctx.device(session.deviceId);
    const deviceName = device?.name ?? 'its device';
    const kept = this.kept(sessionId);
    let whole: ChatMessage[] | undefined;
    let why: string | undefined;
    if (!device?.fullChat) why = `the app on ${deviceName} is too old to read it all again`;
    else if (!this.ctx.online(session.deviceId)) why = `${deviceName} is offline`;
    else {
      try {
        const reply = await this.ctx.ask(session.deviceId, {
          type: 'chat', sessionId, provider: session.provider, transcriptPath: session.transcriptPath, providerSessionId: session.providerSessionId,
        }, 120_000);
        whole = reply.chat;
        if (!whole) why = `${deviceName} did not send it`;
      } catch (e) {
        why = `${deviceName} could not read it (${(e as Error).message})`;
      }
    }
    if (whole && whole.length < kept.length) {
      why = `${deviceName} has less of it than the manager now`;
      whole = undefined;
    }
    const title = this.ctx.names.get(sessionId) ?? session.title ?? session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? 'Session';
    return {
      title, cli: CLI_NAMES[session.provider] ?? session.provider, device: deviceName, cwd: session.cwd, sessionId,
      providerSessionId: session.providerSessionId, messages: whole ?? kept, whole: !!whole, why, at: new Date(), timeZone,
    };
  }

  async export(sessionId: string, timeZone?: string): Promise<{ text: string; fileName: string; whole: boolean; count: number; why?: string }> {
    const chat = await this.chatOf(sessionId, timeZone);
    return { text: chatMarkdown(chat), fileName: chatFileName(chat.title, chat.at, timeZone), whole: chat.whole, count: chat.messages.length, why: chat.why };
  }

  async part(sessionId: string, part: number, timeZone?: string): Promise<ChatPart & { part: number; parts: number; whole: boolean; count: number; why?: string }> {
    if (!Number.isInteger(part) || part < 1) throw new HubError('part is a whole number from 1');
    const chat = await this.chatOf(sessionId, timeZone);
    const parts = chatParts(chat);
    const one = parts[part - 1];
    if (!one) throw new HubError(`This conversation has ${parts.length} part${parts.length === 1 ? '' : 's'}.`);
    return { ...one, part, parts: parts.length, whole: chat.whole, count: chat.messages.length, why: chat.why };
  }

  private subagentSource(sessionId: string): { deviceId: string; provider: ProviderName; transcriptPath: string } {
    const session = this.ctx.session(sessionId);
    if (session.provider !== 'claude' && session.provider !== 'grok') throw new HubError('Only Claude and Grok sessions run sub-agents that can be read.', 409);
    const device = this.ctx.device(session.deviceId);
    if (!device?.subagents) throw new HubError(`The app on ${device?.name ?? 'its device'} needs an update before sub-agents can be read there.`, 409);
    if (!this.ctx.online(session.deviceId)) throw new HubError(`${device.name} is offline`, 409);
    if (!session.transcriptPath) throw new HubError('It has no conversation yet.', 409);
    return { deviceId: session.deviceId, provider: session.provider, transcriptPath: session.transcriptPath };
  }

  async subagents(sessionId: string): Promise<SubagentInfo[]> {
    const { deviceId, ...source } = this.subagentSource(sessionId);
    return (await this.ctx.ask(deviceId, { type: 'subagents', ...source }, 60_000)).subagents ?? [];
  }

  async subagentChat(sessionId: string, agentId: string): Promise<{ messages: ChatMessage[]; cut: boolean }> {
    const { deviceId, ...source } = this.subagentSource(sessionId);
    if (!/^[\w-]{1,80}$/.test(agentId)) throw new HubError('That is not a sub-agent\'s ID');
    const reply = await this.ctx.ask(deviceId, { type: 'subagents', ...source, agentId }, 60_000);
    return { messages: reply.chat ?? [], cut: reply.cut === true };
  }

  /** One of the documents a session wrote for the owner (a path from its `docs`). */
  async doc(sessionId: string, path: unknown): Promise<DocFile> {
    const session = this.ctx.session(sessionId);
    if (typeof path !== 'string' || !path.trim() || path.length > 1024) throw new HubError('Which document?');
    if (!session.docs?.some(d => d.path === path)) throw new HubError('That is not one of its documents', 404);
    const device = this.ctx.device(session.deviceId);
    if (!device?.docs) throw new HubError(`The app on ${device?.name ?? 'its device'} is too old to keep documents; update it there first.`, 409);
    if (!this.ctx.online(session.deviceId)) throw new HubError(`${device.name} is offline`, 409);
    const reply = await this.ctx.ask(session.deviceId, { type: 'doc', sessionId, path }, 60_000);
    if (!reply.doc) throw new HubError('The device did not answer', 502);
    return reply.doc;
  }
}
