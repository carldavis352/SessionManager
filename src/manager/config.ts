// The manager's settings: manager.json in the data folder (SM_MANAGER_CONFIG elsewhere), with SM_*
// environment variables over it. Read and checked in src/shared/config.ts; `init` writes a new one.
export { ConfigError, DEFAULT_PORT, MIN_TOKEN_LENGTH, initManagerConfig, loadManagerConfig, managerConfigPath } from '../shared/config.ts';
export type { ManagerConfig } from '../shared/config.ts';
