// Folders and files on a device: the folder picker, the Explorer, and documents sessions write.

/** A document a session wrote for the owner, in its documents folder. */
export interface DocInfo {
  /** Below the session's documents folder, with forward slashes. */
  path: string;
  size: number;
  /** When it was last written. */
  at: string;
}

/** A document as read: its text, or its bytes in base64 when it is not text; or why there is neither. */
export interface DocFile {
  path: string;
  size: number;
  text?: string;
  data?: string;
  missing?: boolean;
  tooBig?: boolean;
}

/** A document a moved session wrote, carried to the new session's Docs folder: its text, or its bytes (base64). */
export interface CarriedDoc {
  path: string;
  text?: string;
  data?: string;
}

/** The most documents carried on a move, and the most bytes of them in all. */
export const MAX_CARRIED_DOCS = 50;
export const MAX_CARRIED_BYTES = 8 * 1024 * 1024;

export interface FolderEntry {
  path: string;
  /** What to show: the folder's name, or for a search result its path below the approved folder. */
  name: string;
}

/** The approved folders (no path), the folders inside one, or the matches of a search. */
export interface FolderListing {
  path?: string;
  /** Absent for an approved folder itself: above it is the list of approved folders. */
  parent?: string;
  folders: FolderEntry[];
  /** There were more than are listed. */
  truncated?: boolean;
}

/** A folder or file in the Explorer. */
export interface BrowseEntry {
  path: string;
  /** What to show: its name, or for a search result its path below the place it is in. */
  name: string;
  folder?: boolean;
  size?: number;
  /** When it last changed. */
  modified?: string;
  /** The device's uploads folder, among the places to look in. */
  uploads?: boolean;
}

/** The places to look in (no path), what is in one folder (folders first), or what a search found. */
export interface BrowseListing {
  path?: string;
  /** Absent for a place itself: above it is the list of places. */
  parent?: string;
  entries: BrowseEntry[];
  /** There were more than are listed. */
  truncated?: boolean;
}
