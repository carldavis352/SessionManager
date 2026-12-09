// Devices: what a worker says about its computer, and the tailnet as the manager sees it.
import type { CliInfo, GithubHealth } from './models.ts';

export interface DeviceInfo {
  id: string;
  name: string;
  hostname: string;
  platform: string;
  arch: string;
  tailscaleIp?: string;
  clis: CliInfo[];
  /** Folders sessions may be started in. */
  roots: string[];
  // Capabilities: each says this worker can do something older workers cannot.
  /** List and search folders for the folder picker. */
  browse?: boolean;
  /** Take pictures for its AI sessions. */
  uploads?: boolean;
  /** Show the git repositories in its approved folders and edit their files. */
  repos?: boolean;
  /** Commit chosen files and lines, and have an AI CLI write the message. */
  commits?: boolean;
  /** Fetch, pull and push from the page. */
  sync?: boolean;
  /** List every file in a repository, for finding one by name (Ctrl+P). */
  findFiles?: boolean;
  /** Start a session in several folders at once, for a project's repositories. */
  addDirs?: boolean;
  /** Start an AI session with a chosen model and effort, and list its CLIs' models. */
  chooseModel?: boolean;
  /** Can resume a session with another model and effort (the resume message's choice). */
  switchModel?: boolean;
  /** Takes a moved session's documents into the new session's Docs folder (start's docs). */
  carryDocs?: boolean;
  /** Make new files and folders in a repository, and take files uploaded to it. */
  createFiles?: boolean;
  /** Put uncommitted changes back as in the last commit; opens files up to MAX_TEXT_BYTES. */
  discardChanges?: boolean;
  /** List a repository's branches, switch to another and make a new one. */
  switchBranches?: boolean;
  /** Throw away changes left on a branch. */
  discardLeft?: boolean;
  /** Compare two branches: the commits one has that the other does not, and the files it changed. */
  compareBranches?: boolean;
  /** Take any file for its AI sessions, not only pictures, saved in uploadFolder. */
  attachFiles?: boolean;
  /** Where pictures and files for its sessions are saved (older workers: `.sm-uploads` in each session's folder). */
  uploadFolder?: string;
  /** Save pictures and files in a folder the manager names with them (`file`'s folder). */
  uploadFolders?: boolean;
  /** List files for the Explorer, not only folders. */
  browseFiles?: boolean;
  /** Say each repository's commit email, and set a company's in a repository's own git config. */
  commitEmail?: boolean;
  /** Give each AI session a folder for documents for the owner, list them and read them (`doc`). */
  docs?: boolean;
  /** Read the steps AI CLIs take (commands, files read and edited) with their messages. */
  toolSteps?: boolean;
  /** Fork a Claude conversation at one of its messages (`fork`). */
  forks?: boolean;
  /** Read a session's whole conversation again from its CLI's own files (`chat`). */
  fullChat?: boolean;
  /** Say each AI CLI's version, updates and sign-in (CliInfo.health; `checkClis` asks again). */
  cliHealth?: boolean;
  /** Say whether git can reach GitHub with a login, and how the GitHub CLI stands (`github`). */
  githubHealth?: boolean;
  github?: GithubHealth;
  /**
   * Give an AI session the session tools (src/mcp), with a token the manager sends (`sessionTools`)
   * for each session the owner gave them to. Not reported where worker.json says `"sessionTools": false`.
   */
  sessionTools?: boolean;
  /** List the sub-agents Claude and Grok sessions ran, and read their conversations (`subagents`). */
  subagents?: boolean;
  /**
   * Start and resume Claude sessions with Remote Control on, under the name given (StartRequest and
   * `resume`'s remoteControl), and say where each can be followed (SessionInfo.remoteUrl).
   */
  remoteControl?: boolean;
  /** It puts the files a skill brings in a session's folder (`skillFiles`). */
  skillFiles?: boolean;
}

export interface TailnetDevice {
  name: string;
  dnsName?: string;
  ip?: string;
  os: string;
  online: boolean;
  lastSeen?: string;
  owner?: string;
  self?: boolean;
}

export interface DeviceView extends DeviceInfo {
  connected: boolean;
  lastSeen?: string;
  /** The folder the owner chose for its sessions' pictures and files, in place of the worker's own. */
  uploadsTo?: string;
  /** The owner's choice: its Claude sessions start with Remote Control on unless the starter says otherwise. */
  remoteByDefault?: boolean;
}
