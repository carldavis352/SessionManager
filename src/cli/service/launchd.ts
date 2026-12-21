// macOS: a LaunchAgent in ~/Library/LaunchAgents, so the part runs as this account (with its logins
// and keychain) from sign-in, and launchd starts it again if it stops.
import { posix } from 'node:path';
import type { Action } from './systemd.ts';
import type { Plan, ServiceSpec } from './plan.ts';

const { join } = posix;

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const string = (text: string) => `<string>${xml(text)}</string>`;

export const plistPath = (spec: ServiceSpec): string => join(spec.home, 'Library', 'LaunchAgents', `${spec.name}.plist`);

export function launchdPlist(spec: ServiceSpec): string {
  const log = join(spec.dataDir, `${spec.role}.log`);
  const env: [string, string][] = [
    ['NODE_NO_WARNINGS', '1'],
    ['PATH', [...new Set([...spec.pathDirs, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])].join(':')],
    ...(spec.customData ? [['SM_DATA_DIR', spec.dataDir] as [string, string]] : []),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<!-- Made by `session-manager service install`. Run that again rather than editing this file. -->',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${string(spec.name)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    ${string(spec.node)}`,
    `    ${string(spec.script)}`,
    '  </array>',
    `  <key>WorkingDirectory</key>${string(spec.appDir)}`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...env.map(([k, v]) => `    <key>${xml(k)}</key>${string(v)}`),
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    '  <key>ThrottleInterval</key><integer>5</integer>',
    `  <key>StandardOutPath</key>${string(log)}`,
    `  <key>StandardErrorPath</key>${string(log)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function launchdPlan(action: Action, spec: ServiceSpec, uid: number): Plan {
  const domain = `gui/${uid}`;
  const target = `${domain}/${spec.name}`;
  const path = plistPath(spec);
  const log = join(spec.dataDir, `${spec.role}.log`);
  const run = (...args: string[]) => ({ kind: 'run' as const, file: 'launchctl', args });
  switch (action) {
    case 'install':
      return {
        steps: [
          { ...run('bootout', target), mayFail: true },
          { kind: 'write', path, content: launchdPlist(spec) },
          run('bootstrap', domain, path),
          run('enable', target),
        ],
        notes: [`The ${spec.role} runs as this account from sign-in, and starts again if it stops. Its log: ${log}`],
      };
    case 'uninstall':
      return {
        steps: [{ ...run('bootout', target), mayFail: true }, { kind: 'remove', path }],
        notes: [`Removed the ${spec.role} service. Its settings and data are kept in ${spec.dataDir}.`],
      };
    case 'restart':
      return { steps: [run('kickstart', '-k', target)], notes: [`Restarted. Its log: ${log}`] };
    case 'status':
      return { steps: [{ ...run('print', target), mayFail: true }], notes: [] };
    // Disabled as well as unloaded, so signing in again does not load it while it is paused.
    case 'stop':
      return { steps: [run('disable', target), { ...run('bootout', target), mayFail: true }], notes: [] };
    case 'start':
      return {
        steps: [run('enable', target), { ...run('bootstrap', domain, path), mayFail: true }, run('kickstart', target)],
        notes: [`Its log: ${log}`],
      };
  }
}
