// The newest Claude Code and Codex published, and the GitHub CLI's latest release, for the CLIs view
// to say which devices are behind. npm keeps the first two by release channel ("dist-tags": latest,
// stable, …). Claude Code keeps no note of a newer version on a device, and Codex's own note is only
// as new as its last run; Grok and agy check for themselves (their workers say what they found). gh
// checks only when run in a terminal, so its releases on GitHub are read (no sign-in needed).
import type { ProviderName, PublishedVersions } from '../shared/protocol/index.ts';

const PACKAGES: Partial<Record<ProviderName, string>> = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' };
/** The channels worth keeping; npm lists many more for Codex (one per build). */
const CHANNELS = ['latest', 'stable'];
const GH_RELEASE = 'https://api.github.com/repos/cli/cli/releases/latest';

export async function publishedVersions(fetcher: typeof fetch = fetch): Promise<PublishedVersions> {
  const versions: PublishedVersions['versions'] = {};
  for (const [provider, name] of Object.entries(PACKAGES)) {
    try {
      const res = await fetcher(`https://registry.npmjs.org/-/package/${name}/dist-tags`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) continue;
      const tags = await res.json() as Record<string, unknown>;
      const kept = Object.fromEntries(CHANNELS.flatMap(c => (typeof tags[c] === 'string' && /^\d+\.\d+/.test(tags[c] as string) ? [[c, tags[c] as string]] : [])));
      if (Object.keys(kept).length) versions[provider as ProviderName] = kept;
    } catch {
      // npm not reachable now: the next look will do.
    }
  }
  try {
    const res = await fetcher(GH_RELEASE, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'version-check' }, signal: AbortSignal.timeout(15_000) });
    const tag = res.ok ? (await res.json() as { tag_name?: unknown }).tag_name : undefined;
    if (typeof tag === 'string' && /^v?\d+\.\d+/.test(tag)) versions.gh = { latest: tag.replace(/^v/, '') };
  } catch {
    // GitHub not reachable now: the next look will do.
  }
  return { at: new Date().toISOString(), versions };
}
