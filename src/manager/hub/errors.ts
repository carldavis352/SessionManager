// An error with the HTTP status it answers with: thrown by the hub for what was asked wrongly
// (400), what is not there (404), what cannot be done now (409), and devices that fail (502/504).
export class HubError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Text a person gave: trimmed, required unless said, and not longer than `max`. */
export function words(value: unknown, what: string, max: number, required = true): string {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new HubError(`${what} must be text`);
  const text = value.trim();
  if (required && !text) throw new HubError(`${what} is required`);
  if (text.length > max) throw new HubError(`${what} is too long (at most ${max.toLocaleString('en')} characters)`);
  return text;
}

/** A name or title: as words(), on one line (line breaks and runs of spaces become one space). */
export function line(value: unknown, what: string, max: number, required = true): string {
  return words(typeof value === 'string' ? value.replace(/\s+/g, ' ') : value, what, max, required);
}

/** Text from the store put into a prompt's framing (a heading, a quoted title): on one line. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** true, false, or undefined when not given. */
export function flag(value: unknown, what: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new HubError(`${what} is true or false`);
  return value;
}

/** An object body's fields; anything else is refused. Fields named __proto__ and the like never reach a merge. */
export function fields(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) throw new HubError('The request must be a JSON object');
  return body as Record<string, unknown>;
}
