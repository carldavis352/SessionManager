// Calls to the manager's API. The browser's sign-in is an HttpOnly cookie the browser sends by
// itself: no token is ever in the page, a URL or storage. Changes go as JSON (which another site
// cannot send), and the manager checks they come from this page.

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** The sign-in form, which comes back to the place shown now once signed in again. */
export function toSignIn(): void {
  location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
}

/** The sign-in ran out or was taken back: on to the sign-in form. */
function signedOut(): never {
  toSignIn();
  throw new ApiError('Signed out', 401);
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) signedOut();
  const data = await res.json().catch(() => ({})) as { error?: unknown };
  if (!res.ok) throw new ApiError(typeof data.error === 'string' ? data.error : res.statusText || `HTTP ${res.status}`, res.status);
  return data as T;
}

/** A path with its parts encoded, for ids and names that go in one. */
export const path = (strings: TemplateStringsArray, ...values: (string | number)[]): string =>
  strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), '');
