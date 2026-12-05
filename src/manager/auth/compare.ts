// Comparing secrets without telling an attacker how much of a guess was right: both sides are
// hashed first, so neither the contents nor the length leak through timing.
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (text: string) => createHash('sha256').update(text).digest();

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b)) && a.length === b.length;
}
