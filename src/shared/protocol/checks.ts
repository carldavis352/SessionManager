// A tiny vocabulary for checking JSON that arrived over the network. A check returns undefined
// when the value fits, or a short sentence saying where and why it does not ("message.cols must
// be a whole number from 1 to 1000"). No dependencies, no schema compiler.

export type Check = (value: unknown, at: string) => string | undefined;

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The longest an id, name or path in a message may be. Bulk text (terminal output, files) has no limit here. */
export const MAX_ID = 512;

export const str = (max = Infinity): Check => (v, at) =>
  typeof v !== 'string' ? `${at} must be a string` : v.length > max ? `${at} is too long (over ${max} characters)` : undefined;

/** A non-empty string of at most MAX_ID characters: an id, a name, a path. */
export const id: Check = (v, at) => (typeof v !== 'string' || !v ? `${at} must be a non-empty string` : v.length > MAX_ID ? `${at} is too long` : undefined);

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

/** Any object, its contents unchecked: for large answers passed through to pages as they are. */
export const anyObject: Check = (v, at) => (isObject(v) ? undefined : `${at} must be an object`);

/** An object whose every value passes `check`. */
export const record = (check: Check, max = 10_000): Check => (v, at) => {
  if (!isObject(v)) return `${at} must be an object`;
  const entries = Object.entries(v);
  if (entries.length > max) return `${at} has too many entries`;
  for (const [key, value] of entries) {
    const problem = check(value, `${at}.${key}`);
    if (problem) return problem;
  }
  return undefined;
};

/** An object with these fields. Fields not named are allowed (newer peers add some) and left alone. */
export const shape = (fields: Record<string, Check>): Check => (v, at) => {
  if (!isObject(v)) return `${at} must be an object`;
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
  if (typeof kind !== 'string' || !Object.hasOwn(shapes, kind)) return `${at}.${tag} ${JSON.stringify(kind)} is not known`;
  return shapes[kind]!(v, at);
};

/** Turns a check into a type guard. */
export const guard = <T>(check: Check) => (v: unknown): v is T => check(v, 'message') === undefined;
