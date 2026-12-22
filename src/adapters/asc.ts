import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { Adapter, App, QueueItem, Snapshot, Warning } from '../types.js';
import { appleSlot } from '../core/slot-policy.js';
import { resolveAscCredentials } from '../core/asc-credentials.js';
import { array, assertWrite, classifyError, validationCode, type Env, type Fetch, json, jwt, request, segment, str } from './http.js';

const ROOT = 'https://api.appstoreconnect.apple.com';
const REVIEWED = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW', 'ACCEPTED', 'PENDING_DEVELOPER_RELEASE',
  'READY_FOR_SALE', 'READY_FOR_DISTRIBUTION', 'PROCESSING_FOR_DISTRIBUTION']);
const EDITABLE = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED']);
const TERMINAL_REVIEW = new Set(['COMPLETE', 'CANCELED']);

async function credentials(env: Env, home: string) {
  const resolved = await resolveAscCredentials(env, home);
  if (resolved.source === 'none') throw new Error('ASC_CREDENTIALS_REQUIRED');
  return { keyId: resolved.keyId, issuer: resolved.issuer, key: await readFile(resolved.keyPath, 'utf8') };
}

type Options = { env?: Env; fetch?: Fetch; home?: string; token?: () => Promise<string> };
export function makeAsc(options: Options = {}) {
  const env = options.env ?? process.env;
  const send = options.fetch ?? fetch;
  let deferUntil = 0;
  const fetcher: Fetch = async (url, init) => {
    const response = await send(url, init);
    // One ordinary ASC snapshot needs up to six reads before pagination.
    const remaining = /(?:^|;)\s*user-hour-rem:\s*(\d+)\s*(?:;|$)/i.exec(response.headers.get('X-Rate-Limit') ?? '');
    if (remaining) deferUntil = Number(remaining[1]) < 6 ? Date.now() + 300_000 : 0;
    return response;
  };
  let cached: { value: string; expires: number } | undefined;
  const token = options.token ?? (async () => {
    const now = Math.floor(Date.now() / 1000);
    if (cached && now < cached.expires - 30) return cached.value;
    const { keyId, issuer, key } = await credentials(env, options.home ?? (env.HOME || homedir()));
    const expires = now + 600;
    const value = jwt({ alg: 'ES256', kid: keyId, typ: 'JWT' },
      { iss: issuer, iat: now, exp: expires, aud: 'appstoreconnect-v1' }, key, true);
    cached = { value, expires };
    return value;
  });
  async function call(path: string, method = 'GET', data?: unknown, beforeWrite?: () => void) {
    const url = new URL(path, ROOT);
    if (url.origin !== ROOT || !url.pathname.startsWith('/v1/')) throw new Error('ASC_UNEXPECTED_URL');
    const bearer = await token();
    if (method !== 'GET') {
      if (!beforeWrite) throw new Error('ASC_WRITE_GUARD_REQUIRED');
      beforeWrite();
    }
    return request(fetcher, 'ASC', url.href, { method, headers: {
      Authorization: 'Bearer ' + bearer, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
    }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  }
  async function list(path: string, maxEntries = Infinity) {
    const entries: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let next: string | undefined = path;
    while (next) {
      if (seen.has(next) || seen.size >= 100) throw new Error('ASC_PAGINATION_INCOMPLETE');
      seen.add(next);
      const response = json(await call(next));
      entries.push(...array(response.data));
      if (entries.length >= maxEntries) return entries.slice(0, maxEntries);
      const link: unknown = response.links === undefined ? undefined : json(response.links).next;
      next = link == null ? undefined : str(link);
    }
    return entries;
  }
  const attributes = (resource: Record<string, unknown>) => json(resource.attributes);
  const state = (resource: Record<string, unknown>) => str(attributes(resource).appStoreState ?? attributes(resource).appVersionState);
  const rel = (type: string, id: string) => ({ data: { type, id } });
  const idOf = (resource: Record<string, unknown>) => str(resource.id);
  const resource = (value: unknown) => json(json(value).data);

  async function inspect(app: App) {
    if (app.platform !== 'ios' && app.platform !== 'macos') throw new Error('ASC_INVALID_PLATFORM');
    const platform = app.platform === 'ios' ? 'IOS' : 'MAC_OS';
    const matches = (await list('/v1/apps?' + new URLSearchParams({ 'filter[bundleId]': app.bundleId })))
      .filter((row) => attributes(row).bundleId === app.bundleId);
    if (matches.length !== 1) throw new Error('ASC_APP_NOT_UNIQUE');
    const appId = idOf(matches[0]!);
    const appPath = '/v1/apps/' + segment(appId);
    const [versions, reviews] = await Promise.all([
      list(appPath + '/appStoreVersions?' + new URLSearchParams({ 'filter[platform]': platform, limit: '200' })),
      list(appPath + '/reviewSubmissions?' + new URLSearchParams({ 'filter[platform]': platform, limit: '200' })),
    ]);
    if (versions.some((row) => attributes(row).platform !== platform) ||
        reviews.some((row) => attributes(row).platform !== platform)) throw new Error('ASC_PLATFORM_MISMATCH');
    const reviewStates = reviews.map(row => str(attributes(row).state));
    const dateOf = (row: Record<string, unknown>) => Date.parse(str(attributes(row).createdDate));
    if (versions.some(row => !Number.isFinite(dateOf(row)))) throw new Error('ASC_INVALID_VERSION_DATE');
    versions.sort((a, b) => dateOf(b) - dateOf(a));
    const active = versions.find(row => appleSlot(state(row), []) === 'OCCUPIED');
    const row = active ?? versions[0];
    const versionState = row ? state(row) : 'UNKNOWN';
    const selectedState = reviewStates.includes('UNRESOLVED_ISSUES') && appleSlot(versionState, []) !== 'REJECTED'
      ? 'UNRESOLVED_ISSUES' : versionState;
    return { platform, appPath, appId, versions, reviews, row, selectedState, reviewStates,
      slot: appleSlot(selectedState, reviewStates) };
  }

  async function snapshot(row: Record<string, unknown>, base: Snapshot): Promise<Snapshot> {
    const versionId = idOf(row);
    const link = json(await call('/v1/appStoreVersions/' + segment(versionId) + '/relationships/build')).data;
    const releaseType = attributes(row).releaseType;
    return { ...base, version: str(attributes(row).versionString),
      ...(link == null ? {} : { artifactId: idOf(json(link)) }),
      ...(typeof releaseType === 'string' ? { releaseType } : {}) };
  }

  async function syncApp(app: App, warn: Warning): Promise<Snapshot> {
    try {
      const info = await inspect(app);
      const builds = await list('/v1/builds?' + new URLSearchParams({
        'filter[app]': info.appId, 'filter[preReleaseVersion.platform]': info.platform,
        'filter[processingState]': 'VALID', 'filter[expired]': 'false', sort: '-uploadedDate', limit: '1',
      }), 1);
      const submitted = info.reviews.map(attributes)
        .filter(review => appleSlot('UNKNOWN', [str(review.state)]) === 'OCCUPIED')
        .map(review => typeof review.submittedDate === 'string' ? Date.parse(review.submittedDate) : NaN)
        .filter(Number.isFinite);
      const base: Snapshot = { slot: info.slot, state: info.selectedState, ascAppId: info.appId,
        ...(info.slot === 'OCCUPIED' && submitted.length ? { inReviewSince: new Date(Math.max(...submitted)).toISOString() } : {}),
        ...(builds[0] ? { latestBuild: idOf(builds[0]) } : {}) };
      const selected = info.row ? await snapshot(info.row, base) : base;
      const artifactId = selected.artifactId ?? null;
      let display = builds[0];
      if (artifactId && artifactId !== base.latestBuild) {
        display = resource(await call('/v1/builds/' + segment(artifactId)));
        if (idOf(display) !== artifactId) throw new Error('ASC_BUILD_MISMATCH');
      }
      return { ...selected, artifactId, ...(display ? { build: str(attributes(display).version) } : {}) };
    } catch (error) {
      const code = classifyError('ASC', error);
      warn(`ASC_SYNC_UNAVAILABLE:${code}`);
      return { slot: 'UNKNOWN', state: 'UNKNOWN', error: code };
    }
  }

  async function validate(app: App, item: QueueItem) {
    if (!Object.keys(item.notes).length) throw new Error('notes_missing');
    if (app.paused || app.id !== item.appId ||
        !['AFTER_APPROVAL', 'MANUAL'].includes(app.releaseType) ||
        !/^[0-9]+(?:\.[0-9]+){0,2}$/.test(item.version)) throw new Error('ASC_ITEM_NOT_AUTHORIZED');
    for (const [locale, notes] of Object.entries(item.notes)) {
      if (!/^[A-Za-z0-9-]+$/.test(locale) || !notes.trim() || [...notes].length > 4000) throw new Error('ASC_INVALID_NOTES');
    }
    const initial = await inspect(app);
    const matched = initial.versions.filter(x => attributes(x).versionString === item.version);
    if (matched.length > 1 || (matched[0] && !EDITABLE.has(state(matched[0])))) throw new Error('ASC_VERSION_NOT_EDITABLE');
    if (initial.versions.some(x => EDITABLE.has(state(x)) && attributes(x).versionString !== item.version)) throw new Error('ASC_UNRELATED_DRAFT');
    const buildPath = '/v1/builds/' + segment(item.build);
    const [build, buildApp, preRelease] = (await Promise.all([
      call(buildPath), call(buildPath + '/app'), call(buildPath + '/preReleaseVersion'),
    ])).map(resource);
    if (!build || !buildApp || !preRelease || idOf(build) !== item.build || idOf(buildApp) !== initial.appId ||
        attributes(build).processingState !== 'VALID' || attributes(build).expired !== false ||
        attributes(preRelease).platform !== initial.platform ||
        attributes(preRelease).version !== item.version) throw new Error('ASC_BUILD_NOT_ELIGIBLE');

    return { initial, matched, build };
  }

  async function submitVersion(app: App, item: QueueItem, live: boolean, warn: Warning, guard: () => void): Promise<Snapshot> {
    const beforeWrite = () => assertWrite(live, env, 'ASC_WRITE_APPROVED', guard);
    assertWrite(live, env, 'ASC_WRITE_APPROVED', () => undefined);
    if (!item.approved) throw new Error('ASC_ITEM_NOT_AUTHORIZED');
    const { initial, matched, build } = await validate(app, item);
    if (initial.slot !== 'FREE' || initial.reviewStates.some(x => !TERMINAL_REVIEW.has(x))) throw new Error('ASC_SLOT_NOT_FREE');
    const latest = await inspect(app);
    if (latest.slot !== 'FREE' || latest.reviewStates.some(x => !TERMINAL_REVIEW.has(x)) ||
        latest.appId !== initial.appId ||
        JSON.stringify(latest.versions) !== JSON.stringify(initial.versions)) throw new Error('ASC_SLOT_CHANGED');
    const row = matched[0] ?? resource(await call('/v1/appStoreVersions', 'POST', { data: {
      type: 'appStoreVersions', attributes: {
        platform: initial.platform, versionString: item.version, releaseType: app.releaseType,
      }, relationships: { app: rel('apps', initial.appId) },
    } }, beforeWrite));
    const versionId = idOf(row);
    const versionPath = '/v1/appStoreVersions/' + segment(versionId);
    if (attributes(row).releaseType !== app.releaseType) await call(versionPath, 'PATCH', { data: {
      type: 'appStoreVersions', id: versionId, attributes: { releaseType: app.releaseType },
    } }, beforeWrite);
    await call(versionPath + '/relationships/build', 'PATCH', rel('builds', item.build), beforeWrite);
    const localizations = await list(versionPath + '/appStoreVersionLocalizations');
    for (const [locale, whatsNew] of Object.entries(item.notes)) {
      const existing = localizations.find(l => attributes(l).locale === locale);
      if (existing) await call('/v1/appStoreVersionLocalizations/' + segment(idOf(existing)), 'PATCH', { data: {
        type: 'appStoreVersionLocalizations', id: idOf(existing), attributes: { whatsNew },
      } }, beforeWrite);
      else await call('/v1/appStoreVersionLocalizations', 'POST', { data: {
        type: 'appStoreVersionLocalizations', attributes: { locale, whatsNew },
        relationships: { appStoreVersion: rel('appStoreVersions', versionId) },
      } }, beforeWrite);
    }
    const checkedNotes = await list(versionPath + '/appStoreVersionLocalizations');
    if (Object.entries(item.notes).some(([locale, notes]) =>
      checkedNotes.filter(row => attributes(row).locale === locale && attributes(row).whatsNew === notes).length !== 1)) {
      throw new Error('ASC_NOTES_VERIFICATION_FAILED');
    }
    const preSubmit = await inspect(app);
    const current = preSubmit.versions.find(x => idOf(x) === versionId);
    if (preSubmit.appId !== initial.appId || preSubmit.slot !== 'FREE' ||
        preSubmit.reviewStates.some(x => !TERMINAL_REVIEW.has(x)) || !current ||
        !EDITABLE.has(state(current))) throw new Error('ASC_SLOT_CHANGED');
    const checked = await snapshot(current, { slot: preSubmit.slot, state: state(current) });
    if (checked.releaseType !== app.releaseType || checked.artifactId !== item.build || checked.version !== item.version) {
      throw new Error('ASC_PRE_SUBMIT_VERIFICATION_FAILED');
    }
    const submission = resource(await call('/v1/reviewSubmissions', 'POST', { data: {
      type: 'reviewSubmissions', attributes: { platform: initial.platform },
      relationships: { app: rel('apps', initial.appId) },
    } }, beforeWrite));
    const submissionId = idOf(submission);
    await call('/v1/reviewSubmissionItems', 'POST', { data: {
      type: 'reviewSubmissionItems', relationships: {
        reviewSubmission: rel('reviewSubmissions', submissionId), appStoreVersion: rel('appStoreVersions', versionId),
      },
    } }, beforeWrite);
    const submissionPath = '/v1/reviewSubmissions/' + segment(submissionId);
    const beforeSubmit = await inspect(app);
    if (!beforeSubmit.reviews.some(x => idOf(x) === submissionId && attributes(x).state === 'READY_FOR_REVIEW') ||
        beforeSubmit.reviews.some(x => idOf(x) !== submissionId && !TERMINAL_REVIEW.has(str(attributes(x).state)))) {
      throw new Error('ASC_SUBMISSION_CONFLICT');
    }
    const readyVersion = beforeSubmit.versions.find(x => idOf(x) === versionId);
    if (!readyVersion) throw new Error('ASC_PRE_SUBMIT_VERIFICATION_FAILED');
    const ready = await snapshot(readyVersion, { slot: beforeSubmit.slot, state: state(readyVersion) });
    if (ready.releaseType !== app.releaseType || ready.artifactId !== item.build || ready.version !== item.version) {
      throw new Error('ASC_PRE_SUBMIT_VERIFICATION_FAILED');
    }
    await call(submissionPath, 'PATCH', { data: {
      type: 'reviewSubmissions', id: submissionId, attributes: { submitted: true },
    } }, beforeWrite);
    const [freshVersion, freshSubmission] = (await Promise.all([call(versionPath), call(submissionPath)])).map(resource);
    if (!freshVersion || !freshSubmission || idOf(freshVersion) !== versionId || idOf(freshSubmission) !== submissionId ||
        attributes(freshVersion).platform !== initial.platform || attributes(freshSubmission).platform !== initial.platform) {
      throw new Error('ASC_VERIFICATION_FAILED');
    }
    const freshState = state(freshVersion);
    const freshReview = str(attributes(freshSubmission).state);
    const fresh = await snapshot(freshVersion, { slot: appleSlot(freshState, [freshReview]), state: freshState });
    if (fresh.releaseType !== app.releaseType || fresh.artifactId !== item.build || fresh.version !== item.version ||
        (!REVIEWED.has(freshState) && freshReview !== 'WAITING_FOR_REVIEW' && freshReview !== 'IN_REVIEW')) {
      warn('ASC_SUBMISSION_UNVERIFIED');
      throw new Error('ASC_SUBMISSION_UNVERIFIED');
    }
    return { ...fresh, build: str(attributes(build).version) };
  }
  const preflight: NonNullable<Adapter['preflight']> = async (app, item) => {
    try {
      await validate(app, item);
      return { status: 'ok' };
    } catch (error) {
      return { status: 'failed', code: validationCode('ASC', error) };
    }
  };
  return {
    syncApp, submitVersion, preflight,
    deferIdleSync: () => Date.now() < deferUntil,
    async verify() { array(json(await call('/v1/apps?limit=1')).data); },
  };
}

export const asc = makeAsc();
