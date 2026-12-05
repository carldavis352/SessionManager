// How agy's conversations are read, where the manager had to work that out again after an agy
// update (or could not). Pure.
import type { ReaderStatus } from '../../../src/shared/protocol/index.ts';

/** What to say about it under Models: '' while the app's own way still reads them. */
export function readerText(status: ReaderStatus | undefined): string {
  if (!status) return '';
  if (status.working) return 'Antigravity changed how it keeps conversations; the manager is working out how to read them.';
  if (status.problem) {
    const since = status.problemAt && Date.parse(status.problemAt) ? ` since ${new Date(status.problemAt).toLocaleString()}` : '';
    return `Its conversations cannot be read${since}: ${status.problem} Its terminal works as usual.`;
  }
  if (status.learnedAt) {
    const on = Date.parse(status.learnedAt) ? ` on ${new Date(status.learnedAt).toLocaleDateString()}` : '';
    return `Its conversations are read the way ${status.by === 'claude' ? 'Claude' : 'the manager'} worked out${on}` +
      `${status.cliVersion ? `, for agy ${status.cliVersion}` : ''}, after Antigravity changed how it keeps them.`;
  }
  return '';
}
