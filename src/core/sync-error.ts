import { catalogs } from '../i18n.js';
export type SyncErrorDetails = {
  keyPath?: string;
  projectDomain?: string;
  guidance?: string;
};

export const PLAY_AUTH_PERMISSION_GUIDANCE: string = catalogs.ko['guidance.playPermission'];

const VALID_CODES = new Set(['AUTH', 'RATE_LIMIT', 'NETWORK', 'TIMEOUT', 'SERVER', 'NOT_FOUND', 'UNEXPECTED']);
const CONTROL = /[\u0000-\u001f\u007f]/g;
const DOMAIN = /^[a-z0-9](?:[a-z0-9.-]{0,178}[a-z0-9])?$/i;

function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.replace(CONTROL, '').trim();
  return text ? text.slice(0, max) : undefined;
}

function details(value: unknown): SyncErrorDetails {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const keyPath = clean(input.keyPath, 450);
  const domain = clean(input.projectDomain, 190);
  return {
    ...(keyPath ? { keyPath } : {}),
    ...(domain && DOMAIN.test(domain) ? { projectDomain: domain } : {}),
    ...(input.guidance === PLAY_AUTH_PERMISSION_GUIDANCE ? { guidance: PLAY_AUTH_PERMISSION_GUIDANCE } : {}),
  };
}

export function encodeSyncError(code: string, input: SyncErrorDetails = {}): string {
  const safe = details(input);
  return Object.keys(safe).length ? `${code} ${JSON.stringify(safe)}` : code;
}

export function syncErrorCode(error: string | null | undefined): string {
  const code = typeof error === 'string' ? error.split(' ', 1)[0] ?? '' : '';
  return VALID_CODES.has(code) ? code : '';
}

export function syncErrorDetails(error: string | null | undefined): SyncErrorDetails {
  if (typeof error !== 'string') return {};
  const space = error.indexOf(' ');
  if (space < 0) return {};
  try { return details(JSON.parse(error.slice(space + 1))); }
  catch { return {}; }
}

/** Keep the operator-facing diagnostic shape narrow enough that raw adapter text cannot persist secrets. */
export function normalizeSyncError(error: string): string {
  const code = syncErrorCode(error);
  if (!code) return 'UNEXPECTED';
  return code === 'AUTH' ? encodeSyncError(code, syncErrorDetails(error)) : code;
}
