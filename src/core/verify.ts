import { asc } from '../adapters/asc.js';
import { play } from '../adapters/play.js';
import { classifyError } from '../adapters/http.js';
import { RepositoryError, type Repository } from '../db/repository.js';
import type { App } from '../types.js';
import { writeEnabled } from './worker-state.js';
import { sharedPlayCredentialWarnings, type PlayCredentialWarning } from './setup.js';

export interface Probes {
  asc: () => Promise<void>;
  play: (app: App) => Promise<void>;
  credentialWarnings?: (apps: readonly App[]) => Promise<PlayCredentialWarning[]>;
}
const defaultProbes: Probes = { asc: asc.verify, play: play.verify };
const lastVerify = new WeakMap<Repository, number>();

async function probe(provider: 'ASC' | 'PLAY', read: () => Promise<void>) {
  try { await read(); return { ok: true } as const; }
  catch (error) { return { ok: false, error: classifyError(provider, error) } as const; }
}

export async function verifySetup(repo: Repository, probes?: Probes) {
  const active = probes ?? defaultProbes;
  const now = repo.now();
  if (now - (lastVerify.get(repo) ?? -Infinity) < 60_000) throw new RepositoryError(429, 'verify_rate_limited');
  lastVerify.set(repo, now);
  const apple = await probe('ASC', active.asc);
  const apps = [];
  for (const app of repo.apps()) {
    if (app.platform === 'android') apps.push({ appId: app.id, ...await probe('PLAY', () => active.play(app)) });
  }
  const failure = apps.find(row => !row.ok);
  const warnings = active.credentialWarnings
    ? await active.credentialWarnings(repo.apps())
    : probes ? [] : await sharedPlayCredentialWarnings(repo.apps());
  return {
    asc: apple,
    play: !apps.length ? { skipped: true, ...(warnings.length ? { warnings } : {}) }
      : { ok: !failure, ...(failure && { error: failure.error }), apps, ...(warnings.length ? { warnings } : {}) },
    writeApproval: { asc: writeEnabled({ platform: 'ios' }), play: writeEnabled({ platform: 'android' }) },
  };
}
