// Choosing skills: chips for the ones chosen (× takes one off) and a list to add one. Used by New
// session, a task, the overseer and a running session. Where the session's CLI is known, only
// skills with something for it are offered, and one chosen without is marked.
import type { SkillInfo } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { skillCliName, skillFor } from '../logic/skills.ts';
import { onWork, work } from '../app/work.ts';

export interface SkillPick {
  /** The element to put in the page. */
  element: HTMLElement;
  set(ids: readonly string[]): void;
  get(): string[];
  render(): void;
}

const skills = (): SkillInfo[] => work.now.skills;
export const skillName = (id: string): string => skills().find(s => s.id === id)?.name ?? 'a deleted skill';

const pickers = new Set<SkillPick>();
onWork(() => { for (const p of pickers) p.render(); });

/** `onChange` gets the list as it now is; `cli()` is the CLI of the session they are for, where known. */
export function skillPicker(onChange?: (ids: string[]) => void, options: { cli?: () => string | undefined; label?: string } = {}): SkillPick {
  let ids: string[] = [];
  const chips = h('span', { className: 'chips' });
  const add = h('select', { attrs: { 'aria-label': options.label ?? 'Add a skill' } });
  const element = h('span', { className: 'skill-pick' }, chips, add);
  const changed = () => { pick.render(); onChange?.([...ids]); };
  add.addEventListener('change', () => {
    if (!add.value || ids.includes(add.value)) return;
    ids = [...ids, add.value];
    changed();
  });
  const pick: SkillPick = {
    element,
    set(next) {
      // A skill deleted since is left out; until the skills are here, all are kept.
      ids = [...next].filter(id => !work.loaded || skills().some(s => s.id === id));
      pick.render();
    },
    get: () => [...ids],
    render() {
      const cli = options.cli?.();
      chips.replaceChildren(...ids.map(id => {
        const skill = skills().find(s => s.id === id);
        const usable = !skill || skillFor(skill, cli);
        return h('span', {
          className: `chip${usable ? '' : ' unusable'}`,
          title: usable ? skill?.description ?? '' : `Nothing in it for ${skillCliName(cli!)}: it is written for ${(skill.clis ?? []).map(skillCliName).join(', ')} only`,
        }, usable ? skillName(id) : `${skillName(id)} (not for ${skillCliName(cli!)})`,
        h('button', { type: 'button', className: 'chip-off', textContent: '×', title: `Take ${skillName(id)} off`, on: { click: () => { ids = ids.filter(x => x !== id); changed(); } } }));
      }));
      const left = skills().filter(s => !ids.includes(s.id) && skillFor(s, cli));
      const others = skills().filter(s => !ids.includes(s.id)).length - left.length;
      add.replaceChildren(h('option', {
        value: '',
        textContent: !skills().length ? 'No skills yet (add them under Skills)'
          : !left.length ? (others ? `None more for ${skillCliName(cli!)}` : 'All of them added') : ids.length ? 'Add…' : 'Add a skill…',
      }), ...left.map(s => h('option', {
        value: s.id, title: s.description,
        textContent: s.anyCli ? s.name : `${s.name} (${(s.clis ?? []).map(skillCliName).join(', ')})`,
      })));
      add.value = '';
      add.disabled = !left.length;
    },
  };
  pickers.add(pick);
  pick.render();
  return pick;
}
