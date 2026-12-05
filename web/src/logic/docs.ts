// The Docs tab's logic: what a session's documents are called, how big they are, how each is shown
// (Markdown, plain text, or only to download), and the name a download gets. Pure.
import type { DocFile, DocInfo } from '../../../src/shared/protocol/index.ts';

/** A size as people read it. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The file's own name, without the folders it is in. */
export const docName = (path: string): string => path.split('/').filter(Boolean).pop() ?? path;

/** How a document read is shown: Markdown, plain text, or (not text, too big, gone) not at all. */
export function docView(doc: Pick<DocFile, 'path' | 'text' | 'missing' | 'tooBig'>): 'markdown' | 'text' | 'none' {
  if (doc.missing || doc.tooBig || doc.text === undefined) return 'none';
  return /\.(md|markdown|mdx)$/i.test(doc.path) ? 'markdown' : 'text';
}

/** Why a document read cannot be shown, or ''. */
export function docProblem(doc: Pick<DocFile, 'text' | 'data' | 'missing' | 'tooBig'>): string {
  if (doc.missing) return 'It is no longer there.';
  if (doc.tooBig) return 'It is larger than 10 MB, more than is shown here.';
  if (doc.text === undefined) return doc.data !== undefined ? 'It is not text: download it to open it.' : 'It could not be read.';
  return '';
}

/** The documents, newest first (as the worker lists them; kept so when a list comes in another order). */
export const newestFirst = (docs: readonly DocInfo[]): DocInfo[] =>
  [...docs].sort((a, b) => b.at.localeCompare(a.at) || a.path.localeCompare(b.path));

/** The type a download is given, from the file's name. */
export function docType(path: string): string {
  const ext = path.toLowerCase().split('.').pop() ?? '';
  const types: Record<string, string> = {
    md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/plain',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
  };
  return types[ext] ?? 'application/octet-stream';
}
