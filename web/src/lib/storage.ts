// What this browser remembers between visits: how the list is arranged, what is folded, which
// replies were seen. Never a token or anything secret (sign-in is an HttpOnly cookie). Private
// browsing may refuse storage: then nothing is remembered.

const PREFIX = 'sm-';

export function load(key: string): string | null {
  try { return localStorage.getItem(PREFIX + key); } catch { return null; }
}

export function save(key: string, value: string): void {
  try { localStorage.setItem(PREFIX + key, value); } catch { /* private browsing: not kept */ }
}

export function loadJson<T>(key: string, fallback: T, check: (value: unknown) => boolean = () => true): T {
  try {
    const value: unknown = JSON.parse(load(key) ?? 'null');
    return value !== null && check(value) ? value as T : fallback;
  } catch {
    return fallback;
  }
}

export const saveJson = (key: string, value: unknown): void => save(key, JSON.stringify(value));

/** A set of strings kept in storage (folded sections, hidden lists). */
export function storedSet(key: string): { has(id: string): boolean; toggle(id: string, on?: boolean): boolean; values(): ReadonlySet<string> } {
  const set = new Set(loadJson<string[]>(key, [], v => Array.isArray(v)).filter(x => typeof x === 'string'));
  return {
    has: id => set.has(id),
    toggle(id, on = !set.has(id)) {
      if (on) set.add(id); else set.delete(id);
      saveJson(key, [...set]);
      return on;
    },
    values: () => set,
  };
}
