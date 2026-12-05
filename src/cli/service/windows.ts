// Windows. The worker has to run as the person (their AI CLIs' logins), and a Windows service can
// only do that by storing their password. So a scheduled task runs the part as them, with no
// password kept, and either:
//   task:    the task starts at sign-in (no administrator needed), or
//   service: a small service (deploy/windows/session-manager-service.cs) starts the task at boot,
//            starts it again if the part stops, and ends it when the service is stopped (it asks
//            for administrator approval once, to install).
// deploy/windows/service.ps1 does the work; this says what to run, and what that does.
import { win32 } from 'node:path';
import type { Action } from './systemd.ts';
import type { Plan, ServiceSpec } from './plan.ts';

const { join } = win32;

export type WindowsMode = 'task' | 'service';

export const taskName = (spec: ServiceSpec): string => `Session Manager (${spec.name === 'session-manager' ? 'manager' : spec.name.replace(/^session-manager-/, '')})`;

export const serviceScript = (appDir: string): string => join(appDir, 'deploy', 'windows', 'service.ps1');

export function windowsArgs(action: Action, spec: ServiceSpec, mode: WindowsMode): string[] {
  return [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', serviceScript(spec.appDir),
    '-Action', action, '-Role', spec.role, '-Mode', mode, '-Name', spec.name, '-TaskName', taskName(spec),
    '-AppDir', spec.appDir, '-Node', spec.node, '-DataDir', spec.dataDir,
    ...(spec.customData ? ['-CustomDataDir'] : []),
  ];
}

export function windowsPlan(action: Action, spec: ServiceSpec, mode: WindowsMode): Plan {
  const task = taskName(spec);
  const log = join(spec.dataDir, `${spec.role}.log`);
  const notes: string[] = [];
  if (action === 'install') {
    notes.push(mode === 'service'
      ? `The scheduled task "${task}" runs ${spec.script} as you, with no password stored, and the service "${spec.name}" starts it at boot and again if it stops. Installing it asks for administrator approval once. Its log: ${log}`
      : `The scheduled task "${task}" runs ${spec.script} as you from when you sign in, and starts it again if it stops. Its log: ${log}`);
    notes.push(mode === 'service' ? 'To start it at sign-in instead (no administrator needed): --mode task' : 'To start it at boot, before anyone signs in: --mode service (asks for administrator approval once)');
  }
  if (action === 'uninstall') notes.push(`Its settings and data are kept in ${spec.dataDir}.`);
  return { steps: [{ kind: 'run', file: 'powershell.exe', args: windowsArgs(action, spec, mode), ...(action === 'status' ? { mayFail: true } : {}) }], notes };
}
