import { sign } from 'node:crypto';

export type Fetch = typeof fetch;
export type Env = NodeJS.ProcessEnv;

export function jwt(header: object, claims: object, key: string, ec = false): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const message = encode(header) + '.' + encode(claims);
  return message + '.' + sign(ec ? 'sha256' : 'RSA-SHA256', Buffer.from(message),
    ec ? { key, dsaEncoding: 'ieee-p1363' } : key).toString('base64url');
}

export function json(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('INVALID_RESPONSE');
  return value as Record<string, unknown>;
}

export function array(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('INVALID_LIST');
  return value.map(json);
}

export function str(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('INVALID_FIELD');
  return value;
}

export function assertWrite(live: boolean, env: Env, key: string, guard: () => void): void {
  if (live !== true || env[key] !== '1' || process.env[key] !== '1') throw new Error(key + '_REQUIRED');
  guard();
}

function retryDelay(header: string | null) {
  if (header) {
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (!Number.isNaN(ms)) return Math.max(0, Math.min(10_000, ms));
  }
  return 500 + Math.floor(Math.random() * 1001);
}

export async function request(fetcher: Fetch, provider: string, url: string, init: RequestInit,
  delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))): Promise<unknown> {
  const send = () => fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000), cache: 'no-store' });
  const get = (init.method ?? 'GET').toUpperCase() === 'GET';
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try { res = await send(); }
    catch (error) {
      if (!get || attempt || !['NETWORK', 'TIMEOUT'].includes(classifyError('ASC', error))) throw error;
      await delay(retryDelay(null));
      continue;
    }
    if (get && !attempt && [429, 502, 503, 504].includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      await delay(retryDelay(res.headers.get('retry-after')));
      continue;
    }
    if (!res.ok) {
      let quota = false;
      if (res.status === 403) {
        const body = await res.text().catch(() => '');
        quota = /quota\s+exceeded|rate\s*limit|too\s+many\s+requests|resource_exhausted/i.test(body);
      }
      if (quota) {
        if (get && attempt < 2) {
          await delay(attempt === 0
            ? 700 + Math.floor(Math.random() * 801)
            : 1500 + Math.floor(Math.random() * 1001));
          continue;
        }
        throw new Error(provider + '_QUOTA_EXCEEDED');
      }
      throw new Error(provider + '_HTTP_' + res.status);
    }
    return res.status === 204 ? undefined : res.json();
  }
}

export function validationCode(provider: 'ASC' | 'PLAY', error: unknown) {
  if (error instanceof Error && /^(?:ASC|PLAY)_(?:ITEM_NOT_AUTHORIZED|INVALID_NOTES|BUILD_NOT_ELIGIBLE|VERSION_NOT_EDITABLE|UNRELATED_DRAFT|MANUAL_PUBLISHING_UNVERIFIABLE|BUILD_NOT_NEW)$/.test(error.message)) return error.message;
  if (error instanceof Error && error.message === 'notes_missing') return error.message;
  return classifyError(provider, error);
}

export const segment = encodeURIComponent;

const FS_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'EISDIR', 'ENOTDIR']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const NETWORK_CODES = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET']);

export function classifyError(provider: 'ASC' | 'PLAY', error: unknown): string {
  if (!(error instanceof Error)) return 'UNEXPECTED';
  if (error.message === provider + '_QUOTA_EXCEEDED' || error.message === provider + '_OAUTH_QUOTA_EXCEEDED') return 'RATE_LIMIT';
  const match = /^(ASC|PLAY|PLAY_OAUTH)_HTTP_([0-9]{3})$/.exec(error.message);
  if (match && match[1].startsWith(provider)) {
    const status = Number(match[2]);
    if (status === 401 || status === 403) return 'AUTH';
    if (status === 404) return 'NOT_FOUND';
    if (status === 429) return 'RATE_LIMIT';
    if (status >= 500 && status < 600) return 'SERVER';
  }
  if (error.message === 'ASC_APP_NOT_UNIQUE') return 'NOT_FOUND';
  if (['ASC_PARTIAL_CREDENTIALS', 'ASC_INVALID_KEY_ID', 'PLAY_CREDENTIALS_REQUIRED',
    'PLAY_KEY_PATH_NOT_FOUND', 'PLAY_INVALID_CREDENTIALS'].includes(error.message)) return 'AUTH';
  const code = (error as NodeJS.ErrnoException).code ?? (error.cause as NodeJS.ErrnoException | undefined)?.code;
  if (code && FS_ERROR_CODES.has(code)) return 'AUTH';
  if (error.name === 'TimeoutError' || error.name === 'AbortError' || (code && TIMEOUT_CODES.has(code))) return 'TIMEOUT';
  if ((code && NETWORK_CODES.has(code)) || (error instanceof TypeError && error.message.startsWith('fetch failed'))) return 'NETWORK';
  return 'UNEXPECTED';
}
