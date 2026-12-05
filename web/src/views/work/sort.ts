// Sorting repositories with the manager's AI: where each repository in no company belongs (an
// existing company or a new one, and a project where several clearly form one product), or, for a
// company, projects for its repositories that are in none. It only suggests: all are ticked, the
// owner unticks what it got wrong, and File files the rest, making the companies and projects it
// named that do not exist yet. What the AI wrote is shown as text.
import type { RepoSuggestion } from '../../../../src/shared/protocol/index.ts';
import { api } from '../../lib/api.ts';
import { h, setText } from '../../lib/dom.ts';
import { plural } from '../../logic/sessions.ts';
import { suggestionGroups } from '../../logic/work.ts';
import { reposChanged } from '../../app/work.ts';
import { hint, lazy, makeDialog } from '../../ui/dialog.ts';

interface Asked { companyId?: string; list: RepoSuggestion[]; ticked: Set<string>; busy: boolean; error: string }
let suggestion: Asked | null = null;

const parts = lazy(() => {
  const note = hint();
  const list = h('ul', { className: 'pick-list' });
  const dialog = makeDialog({
    id: 'suggest-dialog', title: 'Sort repositories with AI', submit: 'File the ticked ones', className: 'wide-dialog',
    onSubmit: async () => {
      const asked = suggestion;
      if (!asked) return;
      await api('POST', '/api/repos/file', { suggestions: asked.list.filter(s => asked.ticked.has(s.repo)) });
      // Where they are filed shows in Repos and beside the board.
      reposChanged();
    },
  }, note, list);
  dialog.dialog.addEventListener('close', () => { suggestion = null; });
  return { dialog, note, list };
});

const repoCount = (n: number) => plural(n, 'repository', 'repositories');

function renderCount(): void {
  const p = parts();
  const n = suggestion?.ticked.size ?? 0;
  if (!p.dialog.submit) return;
  p.dialog.submit.disabled = !n || !!suggestion?.busy;
  setText(p.dialog.submit, n ? `File ${repoCount(n)}` : 'File the ticked ones');
}

function render(): void {
  const p = parts();
  if (!suggestion) return;
  const { companyId, list, ticked, busy, error } = suggestion;
  p.note.textContent = busy ? 'Asking the manager\'s AI. This can take a minute.'
    : error ? '' : !list.length ? (companyId ? 'It found no projects to suggest.' : 'It could not place any of them.')
      : 'Untick what it got wrong. A company or project marked "new" is made when you file.';
  if (error) p.dialog.error(error);
  p.list.replaceChildren(...suggestionGroups(list).flatMap(([head, items]) => [
    h('li', { className: 'pick-heading', textContent: head }),
    ...items.map(s => {
      const box = h('input', { type: 'checkbox', checked: ticked.has(s.repo), on: { change: () => { if (box.checked) ticked.add(s.repo); else ticked.delete(s.repo); renderCount(); } } });
      return h('li', {}, h('label', { className: 'pick-item', title: s.repo }, box, h('span', { className: 'pick-name', textContent: s.name }),
        s.why ? h('span', { className: 'pick-more', textContent: s.why }) : null));
    }),
  ]));
  renderCount();
}

/** Asks the manager's AI where the repositories in no company belong, or (with a company) projects for its repositories in none. */
export async function suggestFiling(company?: { id: string; name: string }): Promise<void> {
  const p = parts();
  const asked: Asked = { companyId: company?.id, list: [], ticked: new Set(), busy: true, error: '' };
  suggestion = asked;
  p.dialog.heading.textContent = company ? `Projects for ${company.name}` : 'Sort repositories with AI';
  render();
  p.dialog.open();
  try {
    asked.list = await api<RepoSuggestion[]>('POST', '/api/repos/suggest', company ? { companyId: company.id } : {});
    asked.ticked = new Set(asked.list.map(s => s.repo));
  } catch (e) {
    asked.error = (e as Error).message;
  }
  asked.busy = false;
  if (suggestion === asked) render();
}
