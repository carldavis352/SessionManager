// What a service command does, as a plan: files to write or remove and programs to run, in order.
// Each kind of computer (systemd, launchd, Windows) makes a plan; this carries it out, or with
// --dry-run only says what it would do. Nothing here decides what goes in a file.
import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { writeFileAtomic } from '../../shared/files.ts';
import type { Role } from '../common.ts';
import type { CliContext } from '../context.ts';

export interface ServiceSpec {
  role: Role;
  /** The service's name: session-manager (manager) or session-manager-worker, or one given. */
  name: string;
  /** Node, by full path, and the part's main script. */
  node: string;
  appDir: string;
  script: string;
  /** The data folder; `customData` when it is not the account's default (the service is told). */
  dataDir: string;
  customData: boolean;
  /** The account's home folder (the one the service runs as). */
  home: string;
  /** Folders put first on the service's PATH, where the AI CLIs are usually installed. */
  pathDirs: string[];
}

export type Step =
  | { kind: 'write'; path: string; content: string; mode?: number }
  | { kind: 'remove'; path: string }
  | { kind: 'run'; file: string; args: string[]; /** A failure here is fine (stopping what is not running). */ mayFail?: boolean };

export interface Plan {
  steps: Step[];
  /** What to tell the person afterwards (or before, in a dry run). */
  notes: string[];
}

/** A control character (a newline, say) would start a new setting in a unit, plist or task. */
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Refuses a spec with a control character in any value that goes into a file or a command. */
export function checkSpec(spec: ServiceSpec): void {
  for (const [key, value] of Object.entries(spec)) {
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v === 'string' && CONTROL.test(v)) throw new Error(`The service's ${key} has a control character in it, which no unit, plist or task may hold.`);
    }
  }
}

/** An argument as it would be typed, for showing a command. */
export const shown = (word: string): string => (/^[\w@%+=:,./\\-]+$/.test(word) ? word : JSON.stringify(word));

export function describe(step: Step): string {
  if (step.kind === 'write') return `write ${step.path}`;
  if (step.kind === 'remove') return `remove ${step.path}`;
  return `run: ${[step.file, ...step.args].map(shown).join(' ')}${step.mayFail ? '   (a failure here is fine)' : ''}`;
}

/** Carries out a plan, or (dryRun) prints every step and every file in full. */
export async function carryOut(plan: Plan, ctx: CliContext, dryRun: boolean): Promise<number> {
  if (dryRun) {
    ctx.out('Dry run: nothing is changed. It would:');
    for (const step of plan.steps) {
      ctx.out(`- ${describe(step)}`);
      if (step.kind === 'write') ctx.out(step.content.replace(/^/gm, '    ').replace(/\s+$/, ''));
    }
    for (const note of plan.notes) ctx.out(note);
    return 0;
  }
  for (const step of plan.steps) {
    if (step.kind === 'write') {
      await mkdir(dirname(step.path), { recursive: true });
      await writeFileAtomic(step.path, step.content, step.mode ?? 0o644);
      ctx.out(`Wrote ${step.path}`);
    } else if (step.kind === 'remove') {
      await rm(step.path, { force: true });
      ctx.out(`Removed ${step.path}`);
    } else {
      const code = await ctx.run(step.file, step.args);
      if (code !== 0 && !step.mayFail) {
        ctx.out(`Failed: ${describe(step)} (exit code ${code})`);
        return code || 1;
      }
    }
  }
  for (const note of plan.notes) ctx.out(note);
  return 0;
}
