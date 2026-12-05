// A tiny vocabulary for checking JSON that arrived over the network. A check returns undefined
// when the value fits, or a short sentence saying where and why it does not ("message.cols must
// be a whole number from 1 to 1000"). No dependencies, no schema compiler.

export type Check = (value: unknown, at: string) => string | undefined;

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The longest an id, name or path in a message may be. Bulk text (terminal output, files) has no limit here. */
export const MAX_ID = 512;

export const str = (max = Infinity): Check => (v, at) =>
  typeof v !== 'string' ? `${at} must be a string` : v.length > max ? `${at} is too long (over ${max} characters)` : undefined;

/**
 * What an ID may look like: letters, digits, _ . - (up to 128), starting with a letter, digit or _.
 * Never an option (-x), never a path (. .. / \\), never anything a shell or cmd.exe would take apart.
 */
export const idPattern = /^\w[\w.-]{0,127}$/;

/** The IDs this app gives the sessions it starts (UUIDs); sessions found running outside the app have other IDs. */
export const appSessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Whether a value is an ID this app gives its own sessions: the only names a session's folders on a device have. */
export const isAppSessionId = (v: unknown): v is string => typeof v === 'string' && appSessionIdPattern.test(v);

/** A session's, device's, request's, message's or step's ID (see idPattern). */
export const id: Check = (v, at) =>
  typeof v !== 'string' || !v ? `${at} must be a non-empty string`
  : v.length > 128 ? `${at} is too long`
  : idPattern.test(v) ? undefined : `${at} must be an ID (letters, digits, _ . -; not starting with - or .)`;

/** A path or other non-empty text of at most MAX_ID characters, used as data and never as an argument. */
export const pathText: Check = (v, at) => (typeof v !== 'string' || !v ? `${at} must be a non-empty string` : v.length > MAX_ID ? `${at} is too long` : undefined);

/** Keys that would reach an object's prototype if the object were ever merged with Object.assign. */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A key or value as it may appear in a refusal (a log line): at most 64 characters, control characters escaped. */
export function quoted(v: unknown): string {
  if (typeof v !== 'string') return v === undefined ? 'undefined' : v === null ? 'null' : typeof v;
  const cut = v.length > 64 ? `${v.slice(0, 64)}…` : v;
  return `"${cut.replace(/[\x00-\x1f\x7f-\x9f"\\\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`;
}

/** Where a key is, for a refusal: a.b for plain keys, a["…"] (quoted) for any other. */
const keyAt = (at: string, key: string) => (/^[\w-]{1,64}$/.test(key) ? `${at}.${key}` : `${at}[${quoted(key)}]`);

/**
 * Refuses __proto__, constructor and prototype as keys anywhere in a value, and nesting deeper
 * than maxDepth. Iterative, so a deep value cannot overflow the stack.
 */
export function deepKeys(v: unknown, at: string, maxDepth = 64): string | undefined {
  const stack: [unknown, string, number][] = [[v, at, 0]];
  while (stack.length) {
    const [x, where, depth] = stack.pop()!;
    if (typeof x !== 'object' || x === null) continue;
    if (depth > maxDepth) return `${where} is nested too deeply`;
    if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) if (typeof x[i] === 'object' && x[i] !== null) stack.push([x[i], `${where}[${i}]`, depth + 1]);
      continue;
    }
    for (const key of Object.keys(x)) {
      if (FORBIDDEN_KEYS.has(key)) return `${keyAt(where, key)} is not allowed`;
      const value = (x as Record<string, unknown>)[key];
      if (typeof value === 'object' && value !== null) stack.push([value, keyAt(where, key), depth + 1]);
    }
  }
  return undefined;
}

export const text = str();
export const bool: Check = (v, at) => (typeof v === 'boolean' ? undefined : `${at} must be true or false`);
export const num: Check = (v, at) => (typeof v === 'number' && Number.isFinite(v) ? undefined : `${at} must be a number`);

export const int = (min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): Check => (v, at) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? undefined : `${at} must be a whole number from ${min} to ${max}`;

export const pattern = (re: RegExp, what: string): Check => (v, at) =>
  typeof v === 'string' && re.test(v) ? undefined : `${at} must be ${what}`;

export const oneOf = <T>(values: readonly T[]): Check => (v, at) =>
  values.includes(v as T) ? undefined : `${at} must be one of ${values.map(x => JSON.stringify(x)).join(', ')}`;

export const literal = (value: unknown): Check => (v, at) => (v === value ? undefined : `${at} must be ${JSON.stringify(value)}`);

export const opt = (check: Check): Check => (v, at) => (v === undefined ? undefined : check(v, at));
export const nullable = (check: Check): Check => (v, at) => (v === null ? undefined : check(v, at));

export const list = (check: Check, max = 100_000): Check => (v, at) => {
  if (!Array.isArray(v)) return `${at} must be a list`;
  if (v.length > max) return `${at} has too many entries (over ${max})`;
  for (let i = 0; i < v.length; i++) {
    const problem = check(v[i], `${at}[${i}]`);
    if (problem) return problem;
  }
  return undefined;
};

/**
 * A list whose entries that do not pass `check` are left out (removed from the list in place)
 * rather than refusing the whole message: for lists in replies, where one odd entry (a terminal
 * with an unusual name) must not cost all the others.
 */
export const someOf = (check: Check, max = 100_000): Check => (v, at) => {
  if (!Array.isArray(v)) return `${at} must be a list`;
  if (v.length > max) return `${at} has too many entries (over ${max})`;
  let kept = 0;
  for (let i = 0; i < v.length; i++) if (check(v[i], `${at}[${i}]`) === undefined) v[kept++] = v[i];
  v.length = kept;
  return undefined;
};

/** Any object, its contents unchecked (but for keys that reach a prototype): for large answers passed through to pages as they are. */
export const anyObject: Check = (v, at) => (isObject(v) ? deepKeys(v, at) : `${at} must be an object`);

/** An object whose every value passes `check`, and every key `key` when given. */
export const record = (check: Check, max = 10_000, key?: Check): Check => (v, at) => {
  if (!isObject(v)) return `${at} must be an object`;
  const entries = Object.entries(v);
  if (entries.length > max) return `${at} has too many entries`;
  for (const [k, value] of entries) {
    if (FORBIDDEN_KEYS.has(k)) return `${keyAt(at, k)} is not allowed`;
    const problem = key?.(k, `${at} key ${quoted(k)}`) ?? check(value, keyAt(at, k));
    if (problem) return problem;
  }
  return undefined;
};

/** An object with these fields. Fields not named are allowed (newer peers add some) and left alone. */
export const shape = (fields: Record<string, Check>): Check => (v, at) => {
  if (!isObject(v)) return `${at} must be an object`;
  for (const key of Object.keys(v)) if (FORBIDDEN_KEYS.has(key)) return `${keyAt(at, key)} is not allowed`;
  for (const [key, check] of Object.entries(fields)) {
    const problem = check(v[key], `${at}.${key}`);
    if (problem) return problem;
  }
  return undefined;
};

/** One of several shapes, told apart by a string field (`type`, `what`). */
export const union = (tag: string, shapes: Record<string, Check>): Check => (v, at) => {
  if (!isObject(v)) return `${at} must be an object`;
  const kind = v[tag];
  if (typeof kind !== 'string' || !Object.hasOwn(shapes, kind)) return `${at}.${tag} ${quoted(kind)} is not known`;
  return shapes[kind]!(v, at);
};

/** Turns a check into a type guard. */
export const guard = <T>(check: Check) => (v: unknown): v is T => check(v, 'message') === undefined;

// ---- Values that become arguments, file names or refs on a device ----------------------------

/** Whether text is a git branch or tag name git would take (a subset of git check-ref-format), never an option. */
export function isGitRef(v: string): boolean {
  if (!v || v.length > 255 || v.startsWith('-') || v === '@') return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(v) || v.includes('..') || v.includes('@{') || v.includes('//')) return false;
  if (v.startsWith('/') || v.endsWith('/') || v.endsWith('.')) return false;
  return v.split('/').every(part => !part.startsWith('.') && !part.endsWith('.lock'));
}

/** A commit's hash, whole or shortened. */
export const commitHash = pattern(/^[0-9a-f]{4,64}$/i, 'a commit hash');

/** A git ref (HEAD, main, origin/main, a hash), optionally followed by ^ or ~n (abc123^, HEAD~2). */
export const gitRev: Check = (v, at) => {
  if (typeof v !== 'string') return `${at} must be a string`;
  const m = v.length <= 255 ? /^(.*?)((?:[\^~]\d{0,4}){0,8})$/.exec(v) : null;
  return m && isGitRef(m[1]!) ? undefined : `${at} must be a branch, tag or commit (not starting with -)`;
};

/** A branch name, local or remote (origin/main). */
export const gitRef: Check = (v, at) => (typeof v === 'string' && isGitRef(v) ? undefined : `${at} must be a branch name (not starting with -)`);
