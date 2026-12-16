import { isBoardTheme, palette, type BoardTheme } from '../../../../src/shared/protocol/board-theme.ts';
import { boardStyle } from '../../../../src/shared/protocol/board-style.ts';
import { api } from '../../lib/api.ts';
import { h } from '../../lib/dom.ts';
import { load, save } from '../../lib/storage.ts';
import type { Scope } from '../../logic/work.ts';
import type { Board } from './board.ts';

export function themePicker(view: HTMLElement, board: Board) {
  const control = h('details', { hidden: true, className: 'board-appearance' });
  const overview = h('header', { className: 'board-overview', hidden: true });
  view.prepend(overview);
  let sheet: CSSStyleSheet | undefined;
  const banner = h('div', { className: 'board-banner', hidden: true });
  board.element.before(banner);
  let catalog: BoardTheme[] = [];
  let scope: Scope | null = null;
  let current: BoardTheme | undefined;
  let generation = 0;

  function apply(theme?: BoardTheme) {
    if (theme === current) return;
    current = theme;
    if (sheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
      sheet = undefined;
    }
    delete view.dataset.custom;
    const css = theme?.stylesheet && boardStyle(theme.stylesheet);
    if (css) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      view.dataset.custom = '';
    }
    overview.hidden = !theme?.overview;
    overview.replaceChildren();
    const stats = theme?.overview ? h('div', { className: 'board-stats' }) : undefined;
    board.setLabels(theme?.labels, stats);
    if (stats && theme) {
      const line = h('div', { className: 'board-heading' }, stats,
        h('strong', { className: 'board-name', textContent: theme.heading || theme.name }));
      if (theme.logo) line.append(h('img', { src: theme.logo, alt: '', width: 48, height: 48 }));
      overview.append(line, h('div', { className: 'board-rule' }), h('div', { className: 'board-rule' }));
    }
    banner.replaceChildren();
    banner.hidden = !!theme?.overview || !theme?.heading && !theme?.logo;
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
    if (theme.overview) return;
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
