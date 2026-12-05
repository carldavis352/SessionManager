// What any part of the page can ask of the whole: go to a session, say that the place shown changed
// (for the address bar), show a passing message. Filled in by main.ts, so the parts need not
// import each other.

export const nav = {
  /** Opens a session in the Sessions view. */
  openSession: (_id: string): void => {},
  /** Closes the session open (Back on a phone). */
  closeSession: (): void => {},
  /** Opens the Explorer on a device, in a folder. */
  openExplorer: (_deviceId: string, _path?: string): void => {},
  /** Opens Repos at an address's parts (a copy, and a file or change in it). */
  openRepos: (_params: URLSearchParams): void => {},
  /** The place shown changed: with `step`, as a new step in the browser's history. */
  addressChanged: (_step = false): void => {},
  /** Puts a path in the open session's input line or prompt box; says which, or undefined with no session open. */
  putInPrompt: async (_path: string): Promise<string | undefined> => undefined,
  /** Goes to an address of this app, as a link to it would. */
  go: (_href: string): void => {},
  /** A short message under the prompt box (or the list), gone after a few seconds. */
  notice: (_text: string): void => {},
};
