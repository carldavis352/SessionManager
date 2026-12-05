// Skills' pure parts: which skills a session of a CLI gets anything of, which version the editor
// opens on, the versions as the form has them (and whether they changed), and what a pasted
// SKILL.md's header says.
import type { Skill, SkillCli, SkillInfo } from '../../../src/shared/protocol/index.ts';

/** The CLIs a skill can have a version of its own for, as the page names them. */
export const SKILL_CLIS: readonly (readonly [SkillCli, string])[] = [['claude', 'Claude'], ['codex', 'Codex'], ['grok', 'Grok'], ['agy', 'Antigravity'], ['hermes', 'Hermes']];

/** A CLI's name as the page says it. */
export const skillCliName = (cli: string): string => SKILL_CLIS.find(([c]) => c === cli)?.[1] ?? cli;

/** Whether a session of this CLI gets anything of a skill: its instructions for any CLI, or its own version. No CLI: any. */
export const skillFor = (s: Pick<SkillInfo, 'anyCli' | 'clis'>, cli?: string): boolean =>
  !cli || s.anyCli || !!s.clis?.includes(cli as SkillCli);

/** "For Claude, Codex only · " or "Own versions for Claude · " before what a skill is for; '' for one only for any CLI. */
export function skillReach(s: Pick<Skill, 'body' | 'versions'>): string {
  const own = SKILL_CLIS.filter(([c]) => s.versions?.[c]?.trim()).map(([, name]) => name);
  if (!own.length) return '';
  return s.body.trim() ? `Own versions for ${own.join(', ')}` : `For ${own.join(', ')} only`;
}

/** The texts the form holds, by version: '' for any CLI, else a CLI's. */
export type SkillTexts = Partial<Record<'' | SkillCli, string>>;

export const textsOf = (s: Pick<Skill, 'body' | 'versions'>): SkillTexts => ({ '': s.body, ...s.versions });

/** The version the editor shows first: the one for any CLI, or for a skill only for some CLIs the first of them. */
export function versionShown(s: Pick<Skill, 'body' | 'versions'>): '' | SkillCli {
  if (s.body.trim()) return '';
  return SKILL_CLIS.find(([c]) => s.versions?.[c]?.trim())?.[0] ?? '';
}

/** The CLIs' versions with text, in a fixed order (so two can be compared). */
export function versionsIn(texts: SkillTexts | Skill['versions']): Partial<Record<SkillCli, string>> {
  const out: Partial<Record<SkillCli, string>> = {};
  for (const [c] of SKILL_CLIS) {
    const text = (texts as SkillTexts | undefined)?.[c]?.trim();
    if (text) out[c] = text;
  }
  return out;
}

/** What the form would save. */
export interface SkillForm {
  name: string;
  description: string;
  body: string;
  versions: Partial<Record<SkillCli, string>>;
}

export const formOf = (name: string, description: string, texts: SkillTexts): SkillForm =>
  ({ name: name.trim(), description: description.trim(), body: (texts[''] ?? '').trim(), versions: versionsIn(texts) });

/** Whether the form differs from the skill as saved (or from an empty new one). */
export function skillChanged(form: SkillForm, saved: Partial<Pick<Skill, 'name' | 'description' | 'body' | 'versions'>> | null): boolean {
  const was = saved ?? {};
  return form.name !== (was.name ?? '').trim() || form.description !== (was.description ?? '').trim() || form.body !== (was.body ?? '').trim()
    || JSON.stringify(form.versions) !== JSON.stringify(versionsIn(was.versions));
}

/** The name and description a pasted SKILL.md's header gives (a folded description is left out). */
export function skillHeader(text: string): { name?: string; description?: string } {
  const header = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1];
  if (!header) return {};
  const field = (key: string) => header.match(new RegExp(`^${key}\\s*:\\s*(.+)$`, 'im'))?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2');
  const description = field('description');
  return { name: field('name'), ...(description && !/^[>|]/.test(description) ? { description } : {}) };
}
