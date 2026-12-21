// Linux (and a Raspberry Pi): a systemd unit. Run as root, a system service that runs as the
// account given (--user, else the one sudo was run from), starting at boot; otherwise a user service
// in ~/.config/systemd/user, which keeps running after logging out once "linger" is on.
import { posix } from 'node:path';
import type { Plan, ServiceSpec } from './plan.ts';

export type Action = 'install' | 'uninstall' | 'status' | 'restart' | 'stop' | 'start';

export interface SystemdTarget {
  /** A system service running as this account; undefined: a user service. */
  user?: string;
  /** Where user units go: $XDG_CONFIG_HOME/systemd/user. */
  configHome: string;
}

/** A word in a unit file's command line or setting, quoted when it needs it (systemd's rules). */
const word = (text: string) => {
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error('A control character cannot go into a unit file');
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
};
/** % starts a specifier in a unit file. */
const literal = (text: string) => text.replace(/%/g, '%%');

export function unitPath(spec: ServiceSpec, target: SystemdTarget): string {
  return target.user ? `/etc/systemd/system/${spec.name}.service` : posix.join(target.configHome, 'systemd', 'user', `${spec.name}.service`);
}

export function systemdUnit(spec: ServiceSpec, target: SystemdTarget): string {
  const path = [...spec.pathDirs, '/usr/local/bin', '/usr/bin', '/bin'];
  const env = [
    'NODE_NO_WARNINGS=1',
    `PATH=${[...new Set(path)].join(':')}`,
    ...(spec.customData ? [`SM_DATA_DIR=${spec.dataDir}`] : []),
  ];
  return [
    '# Made by `session-manager service install`. Run that again rather than editing this file.',
    '[Unit]',
    `Description=Session Manager ${spec.role}`,
    `After=network-online.target${spec.role === 'manager' ? ' tailscaled.service' : ''}`,
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(target.user ? [`User=${target.user}`] : []),
    `WorkingDirectory=${word(literal(spec.appDir))}`,
    `ExecStart=${word(literal(spec.node))} ${word(literal(spec.script))}`,
    ...env.map(e => `Environment=${word(literal(e))}`),
    'Restart=always',
    'RestartSec=5',
    '',
    '[Install]',
    `WantedBy=${target.user ? 'multi-user.target' : 'default.target'}`,
    '',
  ].join('\n');
}

export function systemdPlan(action: Action, spec: ServiceSpec, target: SystemdTarget): Plan {
  const ctl = (...args: string[]) => ({ kind: 'run' as const, file: 'systemctl', args: target.user ? args : ['--user', ...args] });
  const journal = target.user ? `journalctl -u ${spec.name} -f` : `journalctl --user -u ${spec.name} -f`;
  const path = unitPath(spec, target);
  switch (action) {
    case 'install':
      return {
        steps: [
          { kind: 'write', path, content: systemdUnit(spec, target) },
          ctl('daemon-reload'),
          ctl('enable', spec.name),
          ctl('restart', spec.name),
        ],
        notes: [
          `The ${spec.role} runs as ${target.user ? `a system service, as ${target.user}, from boot` : 'a user service of this account'}. Its log: ${journal}`,
          ...(target.user ? [] : [`So it keeps running after you log out (and starts at boot), turn on linger once: sudo loginctl enable-linger $USER`]),
        ],
      };
    case 'uninstall':
      return {
        steps: [{ ...ctl('disable', '--now', spec.name), mayFail: true }, { kind: 'remove', path }, ctl('daemon-reload')],
        notes: [`Removed the ${spec.role} service. Its settings and data are kept in ${spec.dataDir}.`],
      };
    case 'restart':
      return { steps: [ctl('restart', spec.name)], notes: [`Restarted. Its log: ${journal}`] };
    case 'status':
      return { steps: [{ ...ctl('status', '--no-pager', '--lines=5', spec.name), mayFail: true }], notes: [] };
    // Disabled as well as stopped, so a reboot does not start it while it is paused.
    case 'stop':
      return { steps: [ctl('disable', '--now', spec.name)], notes: [] };
    case 'start':
      return { steps: [ctl('enable', '--now', spec.name)], notes: [`Its log: ${journal}`] };
  }
}
