#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { discoverApps, resolveDiscoveryRootEntries } from './core/discover.js';
import { checkQueue, clearLock, lockStatus, resolveSubmission, tick } from './core/worker.js';
import type { Repository } from './db/repository.js';
import { databasePath } from './db/repository.js';
import { launchdStatus, renderLaunchd } from './launchd.js';
import { configureLanguage, resolveSystemLocale, t } from './i18n.js';

// 인수 오류는 저장소를 열기 전에 나므로 settings 테이블의 language만 가볍게 읽는다
function storedLanguage(): string | undefined {
  try {
    const path = databasePath();
    if (!existsSync(path)) return undefined;
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const raw = db.prepare("SELECT value FROM settings WHERE key='desktop_settings'").get() as { value?: string } | undefined;
      const language = typeof raw?.value === 'string' ? JSON.parse(raw.value)?.language : undefined;
      return language === 'ko' || language === 'en' ? language : undefined;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
configureLanguage('system', resolveSystemLocale('system'));

function configureStoredLanguage(): void {
  const language = storedLanguage() ?? 'system';
  configureLanguage(language, resolveSystemLocale(language));
}

function print(result: unknown): void {
  process.stdout.write(JSON.stringify(result ?? null, null, 2) + '\n');
}

function exactly(args: string[], count: number): void {
  if (args.length !== count || args.some(arg => arg.startsWith('-'))) {
    throw new Error(t('cli.badArgs'));
  }
}

function positiveInteger(value: string | undefined, label: string): number {
  const number = Number(value);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(t('cli.positiveInt', { label }));
  }
  return number;
}

function required(value: string | undefined, label: string): string {
  if (!value?.trim()) throw new Error(t('cli.valueRequired', { label }));
  return value;
}

const stringFlag = { type: 'string' } as const;
function appInput(args: string[]): Record<string, unknown> {
  const { values } = parseArgs({
    args, options: {
      slug: stringFlag, platform: stringFlag, 'repo-path': stringFlag,
      'bundle-id': stringFlag, 'package-name': stringFlag, 'release-type': stringFlag,
      'play-key-path': stringFlag,
    },
  });
  const platform = required(values.platform, '--platform');
  if (platform !== 'ios' && platform !== 'macos' && platform !== 'android') {
    throw new Error(t('cli.platformInvalid'));
  }
  if ((platform === 'android' && values['bundle-id'] !== undefined)
      || (platform !== 'android' && values['package-name'] !== undefined)) {
    throw new Error(t('cli.identifierMismatch'));
  }
  return {
    slug: required(values.slug, '--slug'),
    platform,
    bundleId: platform === 'android' ? required(values['package-name'], '--package-name') : required(values['bundle-id'], '--bundle-id'),
    repoPath: required(values['repo-path'], '--repo-path'),
    ...(values['release-type'] !== undefined ? { releaseType: values['release-type'] } : {}),
    ...(values['play-key-path'] !== undefined ? { playKeyPath: values['play-key-path'] } : {}),
  };
}

function jsonObject(value: string, flag: string, hint: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(t('cli.jsonObject', { flag, hint }));
  }
}

function queueInput(args: string[]): Record<string, unknown> {
  const { values } = parseArgs({
    args, options: { 'app-id': stringFlag, version: stringFlag, build: stringFlag, notes: stringFlag,
      'keep-queued': { type: 'boolean' }, 'companion-tracks': stringFlag },
  });
  return {
    appId: positiveInteger(values['app-id'], '--app-id'),
    version: required(values.version, '--version'),
    build: required(values.build, '--build'),
    notes: values.notes === undefined ? {} : jsonObject(values.notes, '--notes', t('cli.notesHint')),
    ...(values['keep-queued'] ? { keepQueued: true } : {}),
    ...(values['companion-tracks'] === undefined ? {}
      : { companionTracks: jsonObject(values['companion-tracks'], '--companion-tracks', t('cli.companionsHint')) }),
  };
}

async function main(args: string[]): Promise<void> {
  const [command, action, ...rest] = args;
  if (args.length === 0 || (args.length === 1 && (command === '--help' || command === '-h' || command === 'help'))) {
    process.stdout.write(t('cli.help'));
    return;
  }
  if (command === 'launchd') {
    if (action === 'render') {
      if (rest.length > 1 || (rest[0] !== undefined && rest[0] !== '--dry-run' && rest[0] !== '--live')) {
        throw new Error(t('cli.renderExclusive'));
      }
      process.stdout.write(renderLaunchd(rest[0] === '--live'));
      return;
    }
    if (action === 'status') {
      exactly(rest, 0);
      return print(launchdStatus());
    }
    throw new Error(t('cli.launchdSubcommand'));
  }
  if (command === 'apps' && action === 'discover') {
    const { values, positionals } = parseArgs({ args: rest, options: { root: stringFlag }, allowPositionals: true });
    if (positionals.length) throw new Error(t('cli.discoverRootOnly'));
    configureStoredLanguage();
    const { Repository } = await import('./db/repository.js');
    const repo = new Repository();
    try {
      const roots = resolveDiscoveryRootEntries({ root: values.root, env: process.env, repoPaths: repo.apps().map(app => app.repoPath) });
      return print(await discoverApps(roots));
    } finally {
      repo.close();
    }
  }
  if (command === 'serve') {
    exactly(args.slice(1), 0);
    configureStoredLanguage();
    const { createReviewServer, listenHost, listenPort } = await import('./server/index.js');
    const { Repository } = await import('./db/repository.js');
    const repo = new Repository();
    const server = createReviewServer(repo);
    server.once('close', () => repo.close());
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenPort, listenHost, resolve);
    }).catch((error: unknown) => {
      repo.close();
      throw error;
    });
    process.stdout.write(`http://${listenHost}:${listenPort}\n`);
    return;
  }

  let run: (repo: Repository) => unknown | Promise<unknown>;
  if (command === 'apps') {
    switch (action) {
      case 'list':
        exactly(rest, 0);
        run = repo => repo.apps();
        break;
      case 'add': {
        const input = appInput(rest);
        run = repo => repo.addApp(input);
        break;
      }
      case 'update': {
        const appId = positiveInteger(rest[0], t('cli.appId'));
        const { values } = parseArgs({ args: rest.slice(1), options: { 'auto-submit': stringFlag, 'play-key-path': stringFlag } });
        const patch: Record<string, unknown> = {};
        if (values['auto-submit'] !== undefined) {
          if (values['auto-submit'] !== 'true' && values['auto-submit'] !== 'false') throw new Error('--auto-submit true|false');
          patch.autoSubmit = values['auto-submit'] === 'true';
        }
        if (values['play-key-path'] !== undefined) patch.playKeyPath = values['play-key-path'];
        if (!Object.keys(patch).length) throw new Error(t('cli.updateNeedsFlags'));
        run = repo => repo.patchApp(appId, patch);
        break;
      }
      case 'pause':
      case 'resume': {
        exactly(rest, 1);
        const id = positiveInteger(rest[0], t('cli.appId'));
        run = repo => repo.patchApp(id, { paused: action === 'pause' });
        break;
      }
      default: throw new Error(t('cli.unknownApps'));
    }
  } else if (command === 'lock') {
    if (action === 'status') {
      exactly(rest, 0);
      run = lockStatus;
    } else if (action === 'clear' && rest.length === 1 && rest[0] === '--confirm') {
      run = clearLock;
    } else throw new Error('shipq lock status | clear --confirm');
  } else if (command === 'webhook') {
    if (action === 'set') exactly(rest, 1);
    else if (action === 'clear') exactly(rest, 0);
    else throw new Error('shipq webhook set HTTPS_URL | clear');
    run = repo => repo.setWebhookUrl(action === 'set' ? rest[0]! : null);
  } else if (command === 'queue') {
    switch (action) {
      case 'check': {
        if (rest.length > 1) throw new Error('shipq queue check [itemId]');
        const itemId = rest.length ? positiveInteger(rest[0], t('cli.queueId')) : undefined;
        run = repo => checkQueue(repo, itemId);
        break;
      }
      case 'list':
        exactly(rest, 0);
        run = repo => repo.queue();
        break;
      case 'add': {
        const input = queueInput(rest);
        run = repo => repo.addQueue(input);
        break;
      }
      case 'approve':
      case 'unapprove':
      case 'cancel': {
        exactly(rest, 1);
        const id = positiveInteger(rest[0], t('cli.queueId'));
        run = repo => repo.patchQueue(id, { action });
        break;
      }
      case 'resolve': {
        const itemId = positiveInteger(rest[0], t('cli.queueId'));
        const { values } = parseArgs({ args: rest.slice(1), options: { as: stringFlag, confirm: { type: 'boolean' } } });
        if (!values.confirm || (values.as !== 'not-submitted' && values.as !== 'complete')) {
          throw new Error('shipq queue resolve ID --as not-submitted|complete --confirm');
        }
        const outcome = values.as === 'complete' ? 'complete' : 'not_submitted';
        run = repo => resolveSubmission(repo, itemId, outcome);
        break;
      }
      case 'reorder': {
        exactly(rest, 2);
        const id = positiveInteger(rest[0], t('cli.queueId'));
        const position = positiveInteger(rest[1], t('cli.position'));
        run = repo => repo.patchQueue(id, { action, position });
        break;
      }
      case 'set-companions': {
        exactly(rest, 2);
        const id = positiveInteger(rest[0], t('cli.queueId'));
        const tracks = jsonObject(rest[1]!, 'set-companions', t('cli.companionsHint'));
        run = repo => repo.updateQueue(id, { companionTracks: tracks as Record<string, string> });
        break;
      }
      default: throw new Error(t('cli.unknownQueue'));
    }
  } else if (command === 'sync') {
    const { values } = parseArgs({ args: args.slice(1), options: { 'app-id': stringFlag } });
    const scope = values['app-id'] !== undefined ? { appId: positiveInteger(values['app-id'], '--app-id') } : {};
    run = repo => tick(repo, { syncOnly: true, dryRun: true, ...scope });
  } else if (command === 'tick') {
    const { values, positionals } = parseArgs({ args: args.slice(1), options: {
      'dry-run': { type: 'boolean' }, live: { type: 'boolean' }, periodic: { type: 'boolean' },
    } });
    if (positionals.length || (values['dry-run'] && values.live)) {
      throw new Error(t('cli.tickFlags'));
    }
    run = repo => tick(repo, { dryRun: values.live !== true, periodic: values.periodic === true });
  } else {
    throw new Error(t('cli.unknownCommand'));
  }
  configureStoredLanguage();
  const { Repository } = await import('./db/repository.js');
  const repo = new Repository();
  try {
    print(await run(repo));
  } finally {
    repo.close();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : t('cli.failed')) + '\n');
  process.exitCode = 1;
});
