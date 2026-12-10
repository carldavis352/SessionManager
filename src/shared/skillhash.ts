// The hash naming a skill's files (SkillFiles.hash): the manager makes it when a zip is imported,
// and a worker makes it again from the files it is sent before it writes them. Node only.
import { createHash } from 'node:crypto';

/** The same files always have the same hash: each path, its size and its bytes, in order of path. */
export function filesHash(files: Iterable<[string, Uint8Array]>): string {
  const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256');
  for (const [path, data] of sorted) hash.update(`${path}\0${data.length}\0`).update(data);
  return hash.digest('hex');
}
