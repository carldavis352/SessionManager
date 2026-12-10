// A skill can come with files (a skill folder, imported as a zip: SKILL.md beside scripts,
// references and templates). The manager keeps them; when the skill is given to a session, the
// session's worker writes them into a hidden folder in that session's own documents folder, and the
// session is told where. These are the limits and the one check every path in such a folder passes,
// on the manager when the zip is read and again on the worker before anything is written.

/** The most files one skill may bring. */
export const MAX_SKILL_FILES = 200;
/** The most bytes they may hold, all together (unpacked). */
export const MAX_SKILL_FILES_BYTES = 8 * 1024 * 1024;
/** The largest zip the owner may import. */
export const MAX_SKILL_ZIP_BYTES = 8 * 1024 * 1024;
/** How deep a file may be (folders and its name), and how long its whole path. */
export const MAX_SKILL_FILE_DEPTH = 8;
export const MAX_SKILL_PATH = 240;

/** What the files of a skill are: their paths (with `/`), their size, and a hash naming them all. */
export interface SkillFiles {
  /** SHA-256 (hex) of the paths and contents: the same files always have the same hash. */
  hash: string;
  paths: string[];
  bytes: number;
}

/** One of a skill's files as it travels to a worker. */
export interface SkillFile {
  path: string;
  /** Base64. */
  data: string;
}

export const skillFilesHashPattern = /^[0-9a-f]{64}$/;

/** Windows's device names, which no file or folder may be called (with any extension). */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]|conin\$|conout\$)(?:\.|$)/i;
/** What Windows refuses in a name, or a shell reads as more; control and formatting characters. */
const NOT_IN_NAME = /[<>:"|?*\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * Why a path cannot be one of a skill's files; undefined when it can. A path is relative, with `/`
 * between its parts; no part is empty, `.` or `..`, starts with `-` or a space, ends with a dot or
 * a space, is a Windows device name, or has a character Windows refuses. So it can only ever name a
 * file inside the skill's own folder, on every system.
 */
export function skillFileProblem(path: unknown): string | undefined {
  if (typeof path !== 'string' || !path) return 'A file has no name';
  // One way of writing each name (NFC), so two spellings of it are never two files.
  if (path.normalize('NFC') !== path) return `${path.slice(0, 120)} is not written the usual way (NFC)`;
  if (path.length > MAX_SKILL_PATH) return `${path.slice(0, 60)}… is too long a path`;
  const parts = path.split('/');
  if (parts.length > MAX_SKILL_FILE_DEPTH) return `${path.slice(0, 120)} is too many folders deep`;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return `${path.slice(0, 120)} is not a path inside the skill`;
    if (part.length > 100) return `${path.slice(0, 120)} has too long a name in it`;
    if (NOT_IN_NAME.test(part) || /^[- ]/.test(part) || /[. ]$/.test(part) || WINDOWS_DEVICE.test(part)) {
      return `${path.slice(0, 120).replace(/[\p{Cc}\p{Cf}]/gu, '?')} has a name that cannot be used on every system`;
    }
  }
  return undefined;
}

/**
 * A file written the way Claude Code writes skills and agents (SKILL.md, an agent's .md) starts
 * with a header between two `---` lines naming it and saying when to use it. Read, those fill the
 * name and description; the rest is the instructions.
 */
export function readSkillFile(text: string): { name?: string; description?: string; body: string } {
  const header = text.match(/^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!header) return { body: text };
  const field = (key: string) => {
    const m = header[1]!.match(new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'im'));
    // A folded value (description: >) runs on in the indented lines after it.
    let value = m?.[1]?.trim() ?? '';
    if (m && /^[>|][-+]?$/.test(value)) {
      const rest = header[1]!.slice(m.index! + m[0].length).split(/\r?\n/).slice(1);
      const end = rest.findIndex(l => l.trim() && !/^\s/.test(l));
      value = (end === -1 ? rest : rest.slice(0, end)).map(l => l.trim()).filter(Boolean).join(' ');
    }
    return value.replace(/^(["'])(.*)\1$/, '$2').trim() || undefined;
  };
  return { name: field('name'), description: field('description'), body: text.slice(header[0].length) };
}
