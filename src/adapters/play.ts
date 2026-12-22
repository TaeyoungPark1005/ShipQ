import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Adapter, App, QueueItem, Snapshot, Warning } from '../types.js';
import { playSlot } from '../core/slot-policy.js';
import { encodeSyncError, PLAY_AUTH_PERMISSION_GUIDANCE, type SyncErrorDetails } from '../core/sync-error.js';
import { array, assertWrite, classifyError, validationCode, type Env, type Fetch, json, jwt, request, segment, str } from './http.js';

const ROOT = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
const TOKEN = 'https://oauth2.googleapis.com/token';
const PREFIX = 'RELEASE_LIFECYCLE_STATE_';
const TOKEN_MARGIN_SECONDS = 300;
type Options = {
  env?: Env; fetch?: Fetch; token?: () => Promise<string>; minRequestGapMs?: number;
};
type Lifecycle = { state: string; version: string; builds: string[]; inReviewSince?: string };
function assignedPlayKeyPath(app: App, home: string): string | undefined {
  if (!app.playKeyPath?.trim()) return;
  const raw = app.playKeyPath.trim();
  const expanded = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(app.repoPath, expanded);
}
// Read literal Appfile declarations only: never execute repository Ruby code.
export async function findPlayCredentials(app: App, env: Env): Promise<string> {
  const explicit = env.GOOGLE_PLAY_JSON_KEY || env.GOOGLE_APPLICATION_CREDENTIALS || env.PLAY_SERVICE_ACCOUNT_FILE;
  if (explicit) return explicit;
  const home = env.HOME || homedir();
  const names = [app.slug.replace(/-android$/i, ''), basename(app.repoPath).toLowerCase()];
  const exists = async (path: string) => {
    try { return (await stat(path)).isFile(); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return false;
      throw error;
    }
  };
  const assigned = assignedPlayKeyPath(app, home);
  if (assigned) {
    if (await exists(assigned)) return assigned;
    throw new Error('PLAY_KEY_PATH_NOT_FOUND');
  }
  for (const name of new Set(names)) {
    // Slugs come from stored input; do not allow path traversal out of ~/.config.
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || name === '..') continue;
    const path = join(home, '.config', name.toLowerCase(), 'play-service-account.json');
    if (await exists(path)) return path;
  }
  for (const appfile of [join(app.repoPath, 'android', 'fastlane', 'Appfile'), join(app.repoPath, 'fastlane', 'Appfile')]) {
    let text: string;
    try { text = await readFile(appfile, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') continue;
      throw error;
    }
    const match = text.match(/^\s*json_key_file\s*(?:\(\s*)?(['"])([^'"\n]+)\1\s*\)?\s*(?:#.*)?$/m);
    if (!match || match[2]!.includes('#{')) continue;
    const raw = match[2]!;
    const expanded = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
    const candidates = isAbsolute(expanded) ? [expanded] : [resolve(dirname(appfile), expanded), resolve(dirname(dirname(appfile)), expanded), resolve(app.repoPath, expanded)];
    for (const candidate of candidates) if (await exists(candidate)) return candidate;
  }
  const shared = join(home, '.config', 'shipq', 'play-service-account.json');
  if (await exists(shared)) return shared;
  throw new Error('PLAY_CREDENTIALS_REQUIRED');
}

function projectDomain(email: unknown): string | undefined {
  if (typeof email !== 'string') return;
  const parts = email.split('@');
  if (parts.length !== 2) return;
  const domain = parts[1]!.toLowerCase();
  return /^[a-z0-9](?:[a-z0-9.-]{0,178}[a-z0-9])?$/.test(domain) ? domain : undefined;
}

/** Resolve only the non-secret diagnostics operators need. Never return client_email or private_key. */
async function authCredentialDetails(app: App, env: Env): Promise<SyncErrorDetails> {
  try {
    const keyPath = await findPlayCredentials(app, env);
    const output: SyncErrorDetails = { keyPath, guidance: PLAY_AUTH_PERMISSION_GUIDANCE };
    try {
      const value: unknown = JSON.parse(await readFile(keyPath, 'utf8'));
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const domain = projectDomain((value as Record<string, unknown>).client_email);
        if (domain) output.projectDomain = domain;
      }
    } catch { /* Keep the key path even when the file is missing or malformed. */ }
    return output;
  } catch {
    const assigned = assignedPlayKeyPath(app, env.HOME || homedir());
    return assigned ? { keyPath: assigned } : {};
  }
}

export function makePlay(options: Options = {}) {
  const env = options.env ?? process.env;
  const fetcher = options.fetch ?? fetch;
  const minRequestGapMs = options.minRequestGapMs ?? (options.fetch ? 0 : 350);
  const cache = new Map<string, { value: string; expires: number }>();
  let getQueue: Promise<void> = Promise.resolve();
  let lastGetStartedAt = 0;
  function serializedGet<T>(send: () => Promise<T>): Promise<T> {
    const run = getQueue.then(async () => {
      const wait = minRequestGapMs - (Date.now() - lastGetStartedAt);
      if (wait > 0) await new Promise<void>(resolve => setTimeout(resolve, wait));
      lastGetStartedAt = Date.now();
      return send();
    });
    getQueue = run.then(() => undefined, () => undefined);
    return run;
  }
  async function getToken(app: App, forceRefresh = false): Promise<string> {
    if (options.token) return options.token();
    const now = Math.floor(Date.now() / 1000);
    const file = await findPlayCredentials(app, env);
    if (forceRefresh) {
      cache.delete(file);
    } else {
      const cached = cache.get(file);
      if (cached && now < cached.expires - TOKEN_MARGIN_SECONDS) return cached.value;
    }
    const account = json(JSON.parse(await readFile(file, 'utf8')));
    if (account.type !== 'service_account') throw new Error('PLAY_INVALID_CREDENTIALS');
    const assertion = jwt({ alg: 'RS256', typ: 'JWT' }, {
      iss: str(account.client_email), scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: TOKEN, iat: now, exp: now + 3600,
    }, str(account.private_key));
    const oauth = json(await request(fetcher, 'PLAY_OAUTH', TOKEN, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    }));
    if (typeof oauth.expires_in !== 'number' || !Number.isFinite(oauth.expires_in) || oauth.expires_in <= 0) {
      throw new Error('PLAY_INVALID_TOKEN_EXPIRY');
    }
    const value = str(oauth.access_token);
    cache.set(file, { value, expires: now + Math.min(oauth.expires_in, 3600) });
    return value;
  }
  async function call(app: App, path: string, method = 'GET', data?: unknown, write?: () => void) {
    if (method !== 'GET' && !write) throw new Error('PLAY_WRITE_GUARD_REQUIRED');
    const invoke = async (forceRefresh: boolean) => {
      const bearer = await getToken(app, forceRefresh);
      if (method !== 'GET') write!();
      const send = () => request(fetcher, 'PLAY', ROOT + path, { method,
        headers: { Authorization: 'Bearer ' + bearer, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
      return method === 'GET' ? serializedGet(send) : send();
    };
    try {
      return await invoke(false);
    } catch (error) {
      if (method !== 'GET' || !(error instanceof Error) || error.message !== 'PLAY_HTTP_401') throw error;
      return invoke(true);
    }
  }

  function appPath(app: App) {
    if (app.platform !== 'android' || !/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/.test(app.bundleId)) {
      throw new Error('PLAY_INVALID_APP');
    }
    return '/applications/' + segment(app.bundleId);
  }

  async function releases(app: App, path: string): Promise<Lifecycle[]> {
    const result = json(await call(app, path + '/tracks/production/releases'));
    const rows = result.releases === undefined ? [] : array(result.releases);
    if (rows.length >= 20) throw new Error('PLAY_RELEASE_LIST_MAY_BE_TRUNCATED');
    return rows.map((row) => {
      if (row.track !== 'production') throw new Error('PLAY_TRACK_MISMATCH');
      const state = str(row.releaseLifecycleState);
      if (!state.startsWith(PREFIX)) throw new Error('PLAY_UNKNOWN_LIFECYCLE');
      const builds = row.activeArtifacts === undefined
        ? (row.versionCode == null ? [] : [String(row.versionCode)])
        : array(row.activeArtifacts).map(a => String(a.versionCode));
      if (builds.some(code => !/^[1-9][0-9]*$/.test(code))) throw new Error('PLAY_INVALID_ARTIFACT');
      // ReleaseSummary currently omits timestamps. Never infer review age from upload time.
      const since = [row.submittedDate, row.submissionTime, row.releaseTime]
        .find(value => typeof value === 'string' && Number.isFinite(Date.parse(value)));
      return { ...(typeof since === 'string' ? { inReviewSince: new Date(since).toISOString() } : {}),
        state: state.slice(PREFIX.length), version: str(row.releaseName ?? row.name ?? row.versionName), builds };
    });
  }

  async function tracks(app: App, path: string, edit: string) {
    const reply = json(await call(app, path + '/edits/' + segment(edit) + '/tracks'));
    return reply.tracks === undefined ? [] : array(reply.tracks);
  }

  function choose(rows: Lifecycle[]): Snapshot {
    const unsafe = rows.find(x => !['IN_REVIEW', 'NOT_APPROVED', 'APPROVED_NOT_PUBLISHED', 'PUBLISHED'].includes(x.state));
    const live = rows.filter(x => x.state === 'IN_REVIEW');
    const rejected = rows.filter(x => x.state === 'NOT_APPROVED');
    const pending = rows.filter(x => x.state === 'APPROVED_NOT_PUBLISHED');
    const published = rows.filter(x => x.state === 'PUBLISHED').sort(
      (a, b) => Math.max(...b.builds.map(Number)) - Math.max(...a.builds.map(Number)),
    );
    const row = live[0] ?? unsafe ?? rejected[0] ?? pending[0] ?? published[0];
    const state = live.length ? 'IN_REVIEW' : unsafe ? 'UNKNOWN' :
      rejected.length ? 'REJECTED' : pending.length ? 'APPROVED' : published.length ? 'AVAILABLE' : 'UNKNOWN';
    const slot = playSlot(state);
    return { slot, state, ...(row && live.length <= 1 && rejected.length <= 1 && pending.length <= 1
      ? { ...(slot === 'OCCUPIED' && row.inReviewSince ? { inReviewSince: row.inReviewSince } : {}),
          version: row.version, ...(row.builds.length === 1 ? { build: row.builds[0]! }
        : row.builds.length ? { build: String(Math.max(...row.builds.map(Number))), artifactId: null } : {}) } : {}) };
  }

  async function syncApp(app: App, warn: Warning): Promise<Snapshot> {
    let base: Snapshot;
    try {
      const path = appPath(app);
      base = choose(await releases(app, path));
      if (env.PLAY_READ_EDIT_ID) {
        try {
          const production = (await tracks(app, path, env.PLAY_READ_EDIT_ID)).find(x => x.track === 'production');
          const pending = production?.releases === undefined ? [] : array(production.releases);
          if (base.slot === 'FREE' && pending.some(x => x.status !== 'completed')) {
            warn('PLAY_EDIT_HAS_PENDING_RELEASE');
            base = { ...base, slot: 'UNKNOWN', state: 'UNKNOWN' };
          }
        } catch (error) {
          warn('PLAY_EDIT_TRACKS_UNAVAILABLE');
          throw error;
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'PLAY_RELEASE_LIST_MAY_BE_TRUNCATED') {
        return { slot: 'UNKNOWN', state: 'UNKNOWN' };
      }
      const code = classifyError('PLAY', error);
      const encoded = encodeSyncError(code, code === 'AUTH' ? await authCredentialDetails(app, env) : {});
      warn(`PLAY_LIFECYCLE_UNAVAILABLE:${encoded}`);
      return { slot: 'UNKNOWN', state: 'UNKNOWN', error: encoded };
    }
    return base;
  }

  async function validate(app: App, item: QueueItem) {
    if (!Object.keys(item.notes).length) throw new Error('notes_missing');
    if (app.paused || app.id !== item.appId || !/^[1-9][0-9]*$/.test(item.build) ||
        Number(item.build) > 2100000000 || !item.version.trim() || item.version.length > 50) {
      throw new Error('PLAY_ITEM_NOT_AUTHORIZED');
    }
    const companionTracks = item.companionTracks ?? {};
    if (typeof companionTracks !== 'object' || Array.isArray(companionTracks)) throw new Error('PLAY_ITEM_NOT_AUTHORIZED');
    const companions = Object.entries(companionTracks);
    if (companions.length > 8) throw new Error('PLAY_ITEM_NOT_AUTHORIZED');
    for (const [track, code] of companions) {
      if (track === 'production' || !/^[a-z][a-z0-9_:-]{1,63}$/.test(track) || typeof code !== 'string' ||
          !/^[1-9][0-9]*$/.test(code) || Number(code) > 2100000000) throw new Error('PLAY_ITEM_NOT_AUTHORIZED');
    }
    if (app.releaseType !== 'AFTER_APPROVAL') throw new Error('PLAY_MANUAL_PUBLISHING_UNVERIFIABLE');
    const notes = Object.entries(item.notes).map(([language, text]) => {
      if (!/^[A-Za-z0-9-]+$/.test(language) || !text.trim() || [...text].length > 500) throw new Error('PLAY_INVALID_NOTES');
      return { language, text };
    });
    const path = appPath(app);
    const requireNew = (rows: Lifecycle[]) => {
      if (rows.some(row => row.builds.some(build => Number(build) >= Number(item.build)))) throw new Error('PLAY_BUILD_NOT_NEW');
    };
    const rows = await releases(app, path);
    requireNew(rows);
    return { notes, path, rows, requireNew };
  }

  async function submitVersion(app: App, item: QueueItem, live: boolean, warn: Warning, guard: () => void): Promise<Snapshot> {
    const beforeWrite = () => assertWrite(live, env, 'PLAY_WRITE_APPROVED', guard);
    assertWrite(live, env, 'PLAY_WRITE_APPROVED', () => undefined);
    if (!item.approved) throw new Error('PLAY_ITEM_NOT_AUTHORIZED');
    const { notes, path, rows, requireNew } = await validate(app, item);
    const requireClean = (latest: Lifecycle[]) => {
      requireNew(latest);
      if (choose(latest).slot !== 'FREE') throw new Error('PLAY_SLOT_NOT_FREE');
    };
    requireClean(rows);
    if ((await syncApp(app, warn)).slot !== 'FREE') throw new Error('PLAY_SLOT_NOT_FREE');
    requireClean(await releases(app, path));
    const edit = json(await call(app, path + '/edits', 'POST', {}, beforeWrite));
    const editId = str(edit.id);
    const editPath = path + '/edits/' + segment(editId);
    const editTracks = await tracks(app, path, editId);
    const prod = editTracks.find(x => x.track === 'production');
    const existing = prod?.releases === undefined ? [] : array(prod.releases);
    if (existing.some(x => x.status !== 'completed') || existing.length > 1) throw new Error('PLAY_UNSAFE_PRODUCTION_TRACK');
    requireClean(await releases(app, path));
    await call(app, editPath + '/tracks/production', 'PATCH', {
      track: 'production', releases: [{ name: item.version, status: 'completed',
        versionCodes: [item.build], releaseNotes: notes }],
    }, beforeWrite);
    const companions = Object.entries(item.companionTracks ?? {});
    for (const [track, buildCode] of companions) {
      await call(app, editPath + '/tracks/' + segment(track), 'PATCH', {
        track, releases: [{ name: item.version, status: 'completed',
          versionCodes: [buildCode], releaseNotes: notes }],
      }, beforeWrite);
    }
    const editedTracks = await tracks(app, path, editId);
    const verifyStaged = (trackName: string, buildCode: string) => {
      const row = editedTracks.find(x => x.track === trackName);
      if (!row || row.releases === undefined) throw new Error('PLAY_EDIT_VERIFICATION_FAILED');
      const staged = array(row.releases);
      const first = staged[0];
      if (staged.length !== 1 || !first || first.status !== 'completed' || first.name !== item.version ||
          !Array.isArray(first.versionCodes) || first.versionCodes.length !== 1 ||
          String(first.versionCodes[0]) !== buildCode) throw new Error('PLAY_EDIT_VERIFICATION_FAILED');
    };
    verifyStaged('production', item.build);
    for (const [track, buildCode] of companions) verifyStaged(track, buildCode);
    await call(app, editPath + ':validate', 'POST', undefined, beforeWrite);
    requireClean(await releases(app, path));
    await call(app, editPath + ':commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW', 'POST', undefined, beforeWrite);
    const freshRows = await releases(app, path);
    const target = freshRows.find(row => row.version === item.version &&
      row.builds.length === 1 && row.builds[0] === item.build);
    const fresh = choose(freshRows);
    if (!target || !['IN_REVIEW', 'APPROVED_NOT_PUBLISHED', 'PUBLISHED'].includes(target.state) ||
        fresh.version !== item.version || fresh.build !== item.build) {
      warn('PLAY_SUBMISSION_UNVERIFIED');
      throw new Error('PLAY_SUBMISSION_UNVERIFIED');
    }
    return fresh;
  }
  const preflight: NonNullable<Adapter['preflight']> = async (app, item) => {
    try {
      await validate(app, item);
      return { status: 'partial' };
    } catch (error) {
      return { status: 'failed', code: validationCode('PLAY', error) };
    }
  };
  return {
    syncApp, submitVersion, preflight,
    async verify(app: App) { json(await call(app, appPath(app) + '/tracks/production/releases')); },
  };
}

export const play = makePlay();
