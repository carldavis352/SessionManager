// Choosing what a session's tools reach: a preset or a mix of parts, every company or chosen ones,
// and whether only the sessions on its own computer. Used by a session's tools and by a role.
import type { ToolAccess, ToolArea } from '../../../src/shared/protocol/index.ts';
import { ACCESS_PRESETS, TOOL_AREAS, TOOL_AREA_WORDS } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { presetOf, toolsGiven, withBrought } from '../logic/access.ts';
import { onWork, work } from '../app/work.ts';
import { check, hint } from './dialog.ts';

export interface AccessPick {
  element: HTMLElement;
  /** Shows this access; none means every part, everywhere. */
  set(access: ToolAccess | undefined): void;
  get(): ToolAccess;
  /** What is wrong with the choice, for the owner; undefined when it can be given. */
  problem(): string | undefined;
}

const pickers = new Set<() => void>();
onWork(() => { for (const render of pickers) render(); });
let counter = 0;

/** `computer()` names the computer of the session it is for, where there is one. */
export function accessPicker(options: { computer?: () => string | undefined; onChange?: () => void } = {}): AccessPick {
  const id = ++counter;
  let areas: ToolArea[] = [...TOOL_AREAS];
  let preset = 'everything';
  let companies: string[] | null = null;
  const presets = h('div', { className: 'access-presets', attrs: { role: 'radiogroup', 'aria-label': 'What the tools reach' } });
  const parts = h('div', { className: 'access-parts' });
  const companyMode = h('div', { className: 'radio-row', attrs: { role: 'radiogroup', 'aria-label': 'Companies' } });
  const companyList = h('div', { className: 'access-companies' });
  const own = check('Only sessions on its own computer');
  const listing = h('ul', { className: 'access-tools' });
  const element = h('div', { className: 'access-pick' },
    presets, parts,
    h('span', { className: 'field-name', textContent: 'Companies' }), companyMode, companyList,
    own.label,
    h('details', { className: 'access-what' }, h('summary', { textContent: 'What can it do?' }), listing));
  own.box.addEventListener('change', () => options.onChange?.());

  const changed = () => { render(); options.onChange?.(); };
  const radio = (group: string, value: string, label: string, hintText: string, on: boolean, pick: () => void) => {
    const input = h('input', { type: 'radio', name: `access-${group}-${id}`, value, checked: on });
    input.addEventListener('change', () => { if (input.checked) pick(); });
    return h('label', { className: 'check access-choice' }, input, h('span', {}, h('span', { textContent: label }), hintText ? h('small', { className: 'hint', textContent: hintText }) : null));
  };

  function render(): void {
    presets.replaceChildren(...ACCESS_PRESETS.map(p => radio('preset', p.id, p.label, p.hint, preset === p.id, () => { preset = p.id; areas = [...p.areas]; changed(); })),
      radio('preset', 'custom', 'Custom', 'Choose the parts yourself.', preset === 'custom', () => { preset = 'custom'; changed(); }));
    show(parts, preset === 'custom');
    parts.replaceChildren(...TOOL_AREAS.map(area => {
      const c = check(TOOL_AREA_WORDS[area].label, areas.includes(area));
      c.label.title = TOOL_AREA_WORDS[area].hint;
      c.label.append(h('small', { className: 'hint', textContent: TOOL_AREA_WORDS[area].hint }));
      c.box.addEventListener('change', () => {
        areas = TOOL_AREAS.filter(a => (a === area ? c.box.checked : areas.includes(a)));
        changed();
      });
      return c.label;
    }));
    companyMode.replaceChildren(
      radio('co', 'all', 'All companies', '', companies === null, () => { companies = null; changed(); }),
      radio('co', 'some', 'Chosen companies', '', companies !== null, () => { companies ??= []; changed(); }));
    show(companyList, companies !== null);
    companyList.replaceChildren(...(work.now.companies.length ? work.now.companies.map(co => {
      const c = check(co.name, companies?.includes(co.id));
      c.box.addEventListener('change', () => {
        companies = work.now.companies.map(x => x.id).filter(x => (x === co.id ? c.box.checked : companies?.includes(x)));
        changed();
      });
      return c.label;
    }) : [hint('No companies yet (add them under Companies).')]));
    const computer = options.computer?.();
    own.label.lastChild!.textContent = ` Only sessions on ${computer ?? 'its own computer'}`;
    const given = toolsGiven({ areas, ...(companies?.length ? { companies } : {}) });
    listing.replaceChildren(...(given.length ? given.map(t => h('li', { textContent: `${TOOL_AREA_WORDS[t.area].label}: ${t.what}` }))
      : [h('li', { className: 'hint', textContent: 'Nothing: choose at least one part.' })]),
    h('li', { className: 'hint', textContent: 'It can always read the skills.' }));
  }
  pickers.add(render);
  render();

  return {
    element,
    set(access) {
      areas = access ? withBrought(access.areas) : [...TOOL_AREAS];
      preset = presetOf(areas);
      companies = access?.companies ? [...access.companies] : null;
      own.box.checked = !!access?.ownComputer;
      render();
    },
    get: () => ({
      areas: withBrought(areas),
      ...(companies ? { companies: [...companies] } : {}),
      ...(own.box.checked ? { ownComputer: true } : {}),
    }),
    problem: () => !areas.length ? 'Choose at least one part of the tools.' : companies && !companies.length ? 'Choose at least one company, or all companies.' : undefined,
  };
}
