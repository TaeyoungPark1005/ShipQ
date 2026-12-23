import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyDatabaseConsistently } from './legacy.js';
import { t } from '../i18n.js';

export type DatabaseLocationSource = 'environment' | 'config' | 'checkout' | 'standard';

export interface DatabaseLocationOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  /** Source checkout that may own .data/shipq.db. Pass undefined for automatic source/dist detection, null for no checkout. */
  checkoutRoot?: string | null;
}

export interface DatabaseLocation {
  path: string;
  source: DatabaseLocationSource;
  configPath: string;
  standardPath: string;
  checkoutPath?: string;
}

export class DatabaseLocationError extends Error {
  readonly code: 'database_config_invalid' | 'database_config_target_missing' | 'database_location_conflict';
  constructor(code: DatabaseLocationError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function detectedCheckoutRoot(): string | undefined {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  return existsSync(join(root, 'src', 'db', 'repository.ts')) && existsSync(join(root, 'package.json')) ? root : undefined;
}

export function standardDatabasePath(home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'ShipQ', 'shipq.db');
  if (platform === 'win32') return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'ShipQ', 'shipq.db');
  return join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'shipq', 'shipq.db');
}

export function shipqConfigPath(home: string): string {
  return join(home, '.config', 'shipq', 'config.json');
}

type InvalidConfigKey = 'db.configInvalidJson' | 'db.configInvalidShape' | 'db.configInvalidPath';

function invalidConfig(configPath: string, key: InvalidConfigKey): never {
  throw new DatabaseLocationError('database_config_invalid', t(key, { configPath }));
}

function readConfig(configPath: string): { exists: boolean; values: Record<string, unknown> } {
  if (!existsSync(configPath)) return { exists: false, values: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    invalidConfig(configPath, 'db.configInvalidJson');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    invalidConfig(configPath, 'db.configInvalidShape');
  }
  return { exists: true, values: parsed as Record<string, unknown> };
}

function writeConfigDatabasePath(configPath: string, values: Record<string, unknown>, databasePath: string): void {
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(configPath), 0o700);
  const temporary = `${configPath}.tmp-${process.pid}`;
  let fd: number | undefined;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, JSON.stringify({ ...values, databasePath }, null, 2) + '\n');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(temporary, 0o600);
    renameSync(temporary, configPath);
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(temporary, { force: true });
  }
}

/**
 * Resolve the one database location shared by CLI, server, MCP, launchd rendering and Electron.
 * This function intentionally writes config only when adopting an existing checkout database;
 * it never creates the database itself.
 */
export function resolveDatabaseLocation(options: DatabaseLocationOptions = {}): DatabaseLocation {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  const platform = options.platform ?? process.platform;
  const configPath = shipqConfigPath(home);
  const standardPath = standardDatabasePath(home, platform, env);
  const base = { configPath, standardPath };

  const explicit = env.SHIPQ_DB_PATH || env.SHIPQ_DB;
  if (explicit) return { ...base, path: explicit, source: 'environment' };

  const config = readConfig(configPath);
  const configured = config.values.databasePath;
  if (configured !== undefined) {
    if (typeof configured !== 'string' || !configured.trim() || !isAbsolute(configured)) {
      invalidConfig(configPath, 'db.configInvalidPath');
    }
    if (!isFile(configured)) {
      throw new DatabaseLocationError('database_config_target_missing',
        t('db.configTargetMissing', { databasePath: configured, configPath }));
    }
    return { ...base, path: configured, source: 'config' };
  }

  const standardExists = isFile(standardPath);
  const checkoutRoot = options.checkoutRoot === undefined ? detectedCheckoutRoot() : options.checkoutRoot ?? undefined;
  if (checkoutRoot) {
    const data = join(checkoutRoot, '.data');
    const checkoutPath = join(data, 'shipq.db');
    const legacyPath = join(data, 'srq.db');
    const checkoutExists = isFile(checkoutPath);
    const legacyExists = isFile(legacyPath);
    if ((checkoutExists || legacyExists) && standardExists) {
      throw new DatabaseLocationError('database_location_conflict',
        t('db.locationConflict', { standardPath, checkoutPath: checkoutExists ? checkoutPath : legacyPath, configPath }));
    }
    if (checkoutExists || legacyExists) {
      if (!checkoutExists && legacyExists) copyDatabaseConsistently(legacyPath, checkoutPath);
      if (!isFile(checkoutPath)) {
        throw new DatabaseLocationError('database_config_invalid',
          t('db.checkoutMigrationTarget', { checkoutPath }));
      }
      writeConfigDatabasePath(configPath, config.values, checkoutPath);
      return { ...base, path: checkoutPath, checkoutPath, source: 'checkout' };
    }
  }

  return { ...base, path: standardPath, source: 'standard' };
}

export function databasePath(options: DatabaseLocationOptions = {}): string {
  return resolveDatabaseLocation(options).path;
}
