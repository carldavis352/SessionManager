import { isBoardTheme, palette, type BoardTheme } from '../../../../src/shared/protocol/board-theme.ts';
import { api } from '../../lib/api.ts';
import { h } from '../../lib/dom.ts';
import { load, save } from '../../lib/storage.ts';
import type { Scope } from '../../logic/work.ts';
import type { Board } from './board.ts';

export function themePicker(view: HTMLElement, board: Board) {
  const control = h('details', { hidden: true, className: 'board-appearance' });
  const banner = h('div', { className: 'board-banner', hidden: true });
  board.element.before(banner);
  let catalog: BoardTheme[] = [];
  let scope: Scope | null = null;
  let current: BoardTheme | undefined;
  let generation = 0;

  function apply(theme?: BoardTheme) {
    if (theme === current) return;
    current = theme;
    board.setLabels(theme?.labels);
    banner.replaceChildren();
    banner.hidden = !theme?.heading && !theme?.logo;
    for (const key of palette) {
      if (theme) view.style.setProperty('--' + key, theme.colors[key]);
      else view.style.removeProperty('--' + key);
    }
    if (!theme) {
      delete view.dataset.shape;
      delete view.dataset.font;
      delete view.dataset.compact;
      return;
    }
    view.dataset.shape = theme.shape;
    view.dataset.font = theme.font;
    view.dataset.compact = String(theme.compact);
    if (theme.heading) banner.append(theme.heading);
    if (theme.logo) banner.append(h('img', { src: theme.logo, alt: '' }));
  }

  function rebuild() {
    control.hidden = !catalog.length || !scope;
    control.replaceChildren(h('summary', { textContent: 'Appearance' }));
    if (!scope || !catalog.length) return apply();
    const levels: [string, string][] = [['All boards', 'board-theme'], ['Company', 'board-theme-company-' + scope.companyId]];
    if (scope.projectId) levels.push(['Project', 'board-theme-project-' + scope.projectId]);
    const choices = levels.map(([name, key], i) => {
      const pick = h('select', {},
        i ? h('option', { value: '', textContent: 'Inherit' }) : null,
        h('option', { value: 'default', textContent: 'Default' }),
        ...catalog.map(t => h('option', { value: t.id, textContent: t.name })));
      const saved = load(key);
      if (saved) pick.value = catalog.some(t => t.id === saved) ? saved : 'default';
      pick.onchange = () => {
        save(key, pick.value);
        update();
      };
      control.append(h('label', {}, name, pick));
      return pick;
    });
    function update() {
      const id = choices.reduce((id, pick) => pick.value || id, 'default');
      apply(catalog.find(t => t.id === id));
    }
    update();
  }

  return {
    control,
    select(next: Scope | null) {
      if (scope?.companyId === next?.companyId && scope?.projectId === next?.projectId) return;
      scope = next;
      control.open = false;
      rebuild();
    },
    async refresh() {
      const request = ++generation;
      const data = await api('GET', '/api/board-themes').catch(() => []);
      if (request !== generation) return;
      catalog = Array.isArray(data) ? data.filter(isBoardTheme) : [];
      rebuild();
    },
  };
}
