// The owner's claude.ai artifacts: pages Claude publishes on claude.ai, each at a link of its
// own. A session that makes one says where it is, so the manager finds the links in what sessions
// write and keeps each with the session that mentioned it. The pages themselves stay on claude.ai,
// private to the owner's login there: the dashboard links to them, it does not copy them.

/** An artifact's link as a session wrote it: claude.ai/code/artifact/…, claude.ai/artifact/…, claude.ai/public/artifacts/…. */
export const LINK = /https:\/\/claude\.ai\/(?:code\/|public\/)?artifacts?\/[\w-]{6,}/g;

export interface FoundArtifact {
  url: string;
  /** What the message calls it: the text of a Markdown link to it. */
  label?: string;
  /** The line it is on, without the link, to say what it is. */
  context?: string;
}

/** The artifact links in a message, each once. */
export function findArtifacts(text: string): FoundArtifact[] {
  const found = new Map<string, FoundArtifact>();
  for (const m of text.matchAll(LINK)) {
    const url = m[0];
    if (found.has(url)) continue;
    const before = text.slice(0, m.index);
    const lineStart = before.lastIndexOf('\n') + 1;
    const lineEnd = text.indexOf('\n', m.index);
    const line = text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
    // "[Release notes](https://claude.ai/…)": the words in the brackets.
    const label = before.match(/\[([^\]\n]{1,160})\]\($/)?.[1]?.trim();
    const context = line.replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, '$1').replace(LINK, '').replace(/[*_`#>]+/g, '')
      .replace(/\s+/g, ' ').replace(/[\s:–-]+$/, '').trim().slice(0, 240);
    found.set(url, { url, ...(label ? { label } : {}), ...(context && context !== label ? { context } : {}) });
  }
  return [...found.values()];
}
