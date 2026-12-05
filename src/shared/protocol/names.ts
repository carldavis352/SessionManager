// Names that travel in messages: what the protocol accepts, and the stricter forms a worker checks
// or makes where a name becomes a file name or an argument.
//
// The protocol is loose about names that only describe something (a tmux session's, a skill's, a
// sub-agent's, a CLI's conversation): one odd name must not get a whole frame refused. Strictness
// belongs where a name is used: isSafeId before it becomes part of a path or an argument,
// isTmuxName before it is given to tmux, sanitizeFileName before a file is saved under it.
import type { Check } from './checks.ts';
import { idPattern } from './checks.ts';

/** Invisible formatting characters (bidirectional overrides, zero-width): text can show as something else with them. */
const FORMAT = /[​-‏‪-‮⁠-⁩﻿]/;
const FORMAT_ALL = /[​-‏‪-‮⁠-⁩﻿]/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

/** A descriptive name: 1–128 characters, no control or formatting characters, not starting with -. */
export function isLabel(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 128 && !v.startsWith('-') && !CONTROL.test(v) && !FORMAT.test(v);
}

export const label: Check = (v, at) => (isLabel(v) ? undefined : `${at} must be a name (1 to 128 characters, no control characters, not starting with -)`);

/** Whether a value can be part of a file name or an argument as it is (see idPattern). */
export const isSafeId = (v: unknown): v is string => typeof v === 'string' && idPattern.test(v);

/** Whether a name can be given to tmux as a session name: a label without the : and . tmux gives meaning to. */
export const isTmuxName = (v: unknown): v is string => isLabel(v) && !/[:.]/.test(v);

/** Windows's device names, which no file may be called (with any extension). */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(?:\.|$)/i;
const RESERVED = /[\x00-\x1f\x7f/\\:*?"<>|]/g;
const utf8 = (s: string) => new TextEncoder().encode(s).length;

/** The most bytes (UTF-8) of a file name sanitizeFileName makes: below every common file system's 255. */
export const MAX_FILE_NAME_BYTES = 200;

/**
 * A name a file can be saved under on any system, from one a page sent: characters Windows or a
 * shell would read as more (/ \ : * ? " < > | and control characters) become _, formatting
 * characters go, a leading - becomes _, trailing dots and spaces go, Windows device names (aux,
 * con.txt) get a leading _, and it is cut to MAX_FILE_NAME_BYTES keeping its extension.
 */
export function sanitizeFileName(name: string, fallback = 'file'): string {
  let s = name.normalize('NFC').replace(FORMAT_ALL, '').replace(RESERVED, '_').trim().replace(/^-/, '_').replace(/[. ]+$/, '');
  if (!s) s = fallback;
  if (WINDOWS_DEVICE.test(s)) s = `_${s}`;
  if (utf8(s) > MAX_FILE_NAME_BYTES) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
    let base = '';
    let bytes = utf8(ext);
    for (const ch of s.slice(0, s.length - ext.length)) {
      bytes += utf8(ch);
      if (bytes > MAX_FILE_NAME_BYTES) break;
      base += ch;
    }
    s = base.replace(/[. ]+$/, '') + ext;
  }
  return s;
}

/**
 * A file's name as a page sends it with a file: no folders (/ or \), not . or .., no control or
 * formatting characters, not starting with -, at most 1024 bytes. Anything else Windows would
 * refuse (? : * < > | " , aux, a trailing dot) is accepted here and made safe by sanitizeFileName.
 */
export const fileName: Check = (v, at) =>
  typeof v !== 'string' || !v ? `${at} must be a non-empty string`
  : utf8(v) > 1024 ? `${at} is too long`
  : v === '.' || v === '..' || /[/\\]/.test(v) || CONTROL.test(v) || FORMAT.test(v) || v.startsWith('-') ? `${at} must be a file name without folders`
  : undefined;
