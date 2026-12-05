// Terminal queries: a program asks its terminal something (who are you, where is the cursor, what
// colour is the background) by printing an escape sequence, and the terminal types the answer
// back. Live, that is how a CLI learns about its terminal. Replayed, it is not: a page that draws a
// snapshot of earlier output would answer queries the program asked long ago, and its answers
// would be typed into the session (and could answer a question on its screen). So snapshots are
// sent without them, and a page answers live queries only where the owner is at the terminal.
// Every pattern is bounded: output from a session is never trusted to be well-formed.

/**
 * Queries in output (CSI as ESC [ or the 8-bit form):
 * - DA1/DA2/DA3 (c, >c, =c), DSR and cursor position (n, ?n), DECRQM ($p), XTVERSION (>q),
 *   the kitty keyboard query (?u), window reports (11-21 t), DECREQTPARM (x);
 * - DCS: DECRQSS ($q) and XTGETTCAP (+q);
 * - OSC whose value is "?": colours (4, 10, 11, 12, …) and the clipboard (52).
 */
const QUERIES = new RegExp([
  '(?:\\x1b\\[|\\x9b)(?:[>=]?[\\d;]{0,32}c|\\??[\\d;]{0,32}n|\\??[\\d;]{0,32}\\$p|>[\\d;]{0,32}q|\\?u|(?:1[1-9]|2[01])(?:;[\\d;]{0,32})?t|[01]?x)',
  '(?:\\x1bP|\\x90)[$+]q[^\\x1b\\x07\\x9c]{0,1024}(?:\\x1b\\\\|\\x07|\\x9c)',
  '(?:\\x1b\\]|\\x9d)\\d{1,4}(?:;[^\\x07\\x1b\\x9c]{0,256})?;\\?(?:\\x07|\\x1b\\\\|\\x9c)',
].join('|'), 'g');

/** Output without the queries in it, for drawing again: what it shows is the same. */
export function withoutQueries(output: string): string {
  return output.replace(QUERIES, '');
}

/**
 * A terminal's answers to queries, as it types them (one or several in a row): device attributes,
 * status and cursor reports, mode and setting reports, window reports, colours. Never a key a
 * person presses but one: Ctrl+F3 looks like a cursor report, so answers are only held back from a
 * terminal the owner is not at.
 */
const REPLY = '(?:\\x1b\\[[?>]?[\\d;]{0,64}[cnRtu]|\\x1b\\[\\??[\\d;]{0,64}\\$y|\\x1bP[^\\x1b]{0,4096}\\x1b\\\\|\\x1b\\][^\\x07\\x1b]{0,4096}(?:\\x07|\\x1b\\\\))';
const REPLIES = new RegExp(`^(?:${REPLY}){1,16}$`);

export function isQueryReply(data: string): boolean {
  return data.length <= 16 * 4200 && REPLIES.test(data);
}
