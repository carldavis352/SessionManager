// The Docs tab's logic: sizes, names, how a document is shown, and what a download is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docName, docProblem, docType, docView, newestFirst, sizeText } from '../web/src/logic/docs.ts';

test('a document is shown as Markdown, as text, or only to download', () => {
  assert.equal(docView({ path: 'report.md', text: '# Hi' }), 'markdown');
  assert.equal(docView({ path: 'notes/list.txt', text: 'a' }), 'text');
  assert.equal(docView({ path: 'shot.png' }), 'none');
  assert.equal(docView({ path: 'gone.md', missing: true }), 'none');
  assert.equal(docProblem({ data: 'AAAA' }), 'It is not text: download it to open it.');
  assert.equal(docProblem({ tooBig: true }), 'It is larger than 10 MB, more than is shown here.');
  assert.equal(docProblem({ missing: true }), 'It is no longer there.');
  assert.equal(docProblem({ text: '' }), '');
});

test('names, sizes, order and download types', () => {
  assert.equal(docName('plans/2026/plan.md'), 'plan.md');
  assert.deepEqual([sizeText(12), sizeText(2048), sizeText(3 * 1024 * 1024)], ['12 B', '2 KB', '3.0 MB']);
  const docs = newestFirst([{ path: 'a.md', size: 1, at: '2026-12-01T10:00:00Z' }, { path: 'b.md', size: 1, at: '2026-12-02T10:00:00Z' }]);
  assert.deepEqual(docs.map(d => d.path), ['b.md', 'a.md']);
  // A page a session wrote is saved as text, never opened as a page of this site.
  assert.equal(docType('page.html'), 'text/plain');
  assert.equal(docType('report.MD'), 'text/markdown');
  assert.equal(docType('thing.svg'), 'application/octet-stream');
});
