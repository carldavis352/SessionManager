// Devices and folders: which computers can run sessions, with what, and where.
import type { DashboardState, FolderListing } from '../../shared/protocol/index.ts';
import type { Tool } from './common.ts';
import { ago, deviceName, findDevice, isAi, modelOf, modelsLine } from './common.ts';

export const deviceTools: Tool[] = [
  {
    name: 'list_devices',
    description: 'The devices that can run sessions: whether each is connected, which AI CLIs it has with the models and efforts each offers there, and the folders sessions may be started in.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, api) {
      const state: DashboardState = await api('GET', '/api/state');
      const known = new Set(state.devices.flatMap(d => [d.tailscaleIp, d.name.toLowerCase()]).filter(Boolean));
      const others = state.tailnet.filter(t => !(t.ip && known.has(t.ip)) && !known.has(t.name.toLowerCase()));
      const chosen = Object.entries(state.models ?? {}).map(([provider, c]) => `${provider}${modelOf(c)}`);
      return [
        ...state.devices.map(d => {
          const ais = d.clis.filter(c => isAi(c.provider));
          return [
            `${d.name}: ${d.connected ? 'connected' : `offline, last seen ${ago(d.lastSeen)}`} (${d.platform})`,
            `  CLIs: ${ais.map(c => c.provider).join(', ') || 'none'}`,
            ...(!ais.length ? [] : d.chooseModel ? ais.map(modelsLine) : ['  Models: only each CLI\'s own default (its app is too old to choose)']),
            ...(!ais.some(c => c.provider === 'claude') ? []
              : !d.remoteControl || ais.find(c => c.provider === 'claude')?.health?.remoteControl === false ? ['  Remote Control: not available here (its app or Claude needs an update)']
                : [`  Remote Control: its Claude sessions start ${d.remoteByDefault ? 'with' : 'without'} it unless start_session says otherwise`]),
            `  Approved folders: ${d.roots.join(', ')}`,
            `  Sessions: ${state.sessions.filter(s => s.deviceId === d.id).length}`,
          ].join('\n');
        }),
        chosen.length ? `The owner's choice, which a session gets when you name no model or effort (where its CLI has it): ${chosen.join('; ')}` : '',
        others.length ? `On the network without the app, so they cannot run sessions: ${others.map(t => t.name).join(', ')}` : '',
      ].filter(Boolean).join('\n\n') || 'No devices have connected yet.';
    },
  },
  {
    name: 'find_folders',
    description: 'Folders on a device that a session could run in. With only the device: its approved folders. With folder: the folders inside it. With search: folders whose name matches, anywhere in the approved folders. Use it to check that a project exists on a device before starting or moving work there.',
    inputSchema: {
      type: 'object',
      properties: {
        device: deviceName,
        folder: { type: 'string', description: 'Full path of a folder to look inside.' },
        search: { type: 'string', description: 'Words from the folder\'s name, e.g. "daily tools".' },
      },
      required: ['device'],
    },
    async run(args, api) {
      const device = findDevice(await api('GET', '/api/state'), args.device);
      const params = new URLSearchParams();
      if (args.folder) params.set('path', String(args.folder));
      if (args.search) params.set('q', String(args.search));
      const listing: FolderListing = await api('GET', `/api/devices/${encodeURIComponent(device.id)}/folders?${params}`);
      if (!listing.folders.length) return args.search ? `No folder matching "${args.search}" on ${device.name}.` : 'No folders in there.';
      return [
        `${args.search ? `Folders matching "${args.search}"` : listing.path ? `Folders in ${listing.path}` : 'Approved folders'} on ${device.name}:`,
        ...listing.folders.map(f => f.path),
        listing.truncated ? '(There are more; narrow the search.)' : '',
      ].filter(Boolean).join('\n');
    },
  },
];
