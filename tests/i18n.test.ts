import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
// @ts-expect-error 브라우저용 순수 ESM 모듈(타입 선언 없음)
import { catalogs as publicCatalogs, setLanguage as setPublicLanguage, t as publicT, pickLanguage } from '../public/i18n.js';
// @ts-expect-error 브라우저용 순수 ESM 모듈(타입 선언 없음)
import * as ui from '../public/ui.js';
import { catalogs as serverCatalogs, configureLanguage, applySettingsLanguage, getLanguage, pickLanguage as pickServerLanguage, t as serverT, systemLocaleFromEnv } from '../src/i18n.js';
import { Repository } from '../src/db/repository.js';
import { createReviewServer, listenHost } from '../src/server/index.js';
import { tick, type TickOptions } from '../src/core/worker.js';
import type { Snapshot } from '../src/types.js';

const KOREAN = /[가-힯ㄱ-ㅎㅏ-ㅣ]/;

function placeholders(value: unknown): string[] {
  if (typeof value === 'string') return [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  if (value && typeof value === 'object') {
    return [...new Set(Object.values(value as Record<string, string>).flatMap(placeholders))].sort();
  }
  return [];
}

test('public catalog has identical ko/en key sets and matching placeholders', () => {
  const koKeys = Object.keys(publicCatalogs.ko).sort();
  const enKeys = Object.keys(publicCatalogs.en).sort();
  assert.deepEqual(enKeys, koKeys);
  assert.ok(koKeys.length > 300, 'catalog size');
  for (const key of koKeys) {
    const koValue = (publicCatalogs.ko as Record<string, unknown>)[key];
    const enValue = (publicCatalogs.en as Record<string, unknown>)[key];
    assert.deepEqual(placeholders(enValue), placeholders(koValue), key);
    // settings.languageKo는 언어 고유명사(한국어)라 양쪽 카탈로그 모두 한글이다
    if (key !== 'settings.languageKo') {
      assert.ok(!KOREAN.test(typeof enValue === 'string' ? enValue : JSON.stringify(enValue)), `en must not contain Korean: ${key}`);
    }
  }
  // 고정 용어
  const en = publicCatalogs.en as Record<string, string>;
  assert.equal(en['state.review'], 'In Review');
  assert.equal(en['state.waiting'], 'Waiting for Review');
  assert.equal(en['state.rejected'] ?? en['kind.rejected'] ?? '', en['state.rejected'] ?? 'Rejected');
  assert.equal(en['state.free'], 'Open slot');
  assert.equal(en['metric.queue'], 'Queue');
  assert.equal(en['pause.all'], 'Pause all');
  assert.equal(en['head.guide'], 'Getting Started');
  assert.match(en['mode.dry-run'] ?? '', /Dry run/i);
  assert.match(en['metric.autoOn'] ?? '', /uto-submit/);
  // 영어 사용자 문구는 문장 끝 마침표와 em dash를 쓰지 않는다
  for (const key of enKeys) {
    const value = (publicCatalogs.en as Record<string, unknown>)[key];
    for (const text of typeof value === 'string' ? [value] : Object.values(value as Record<string, string>)) {
      assert.ok(!text.includes('—'), `em dash: ${key}`);
    }
  }
});

test('server catalog has identical ko/en key sets and matching placeholders', () => {
  const koKeys = Object.keys(serverCatalogs.ko).sort();
  const enKeys = Object.keys(serverCatalogs.en).sort();
  assert.deepEqual(enKeys, koKeys);
  for (const key of koKeys) {
    assert.deepEqual(placeholders((serverCatalogs.en as Record<string, unknown>)[key]),
      placeholders((serverCatalogs.ko as Record<string, unknown>)[key]), key);
    const enValue = (serverCatalogs.en as Record<string, unknown>)[key];
    assert.ok(!KOREAN.test(String(enValue)), `en must not contain Korean: ${key}`);
  }
});

test('no Korean string literals remain in code outside the catalog files', () => {
  const files: string[] = [];
  for (const file of readdirSync('public')) {
    if (file.endsWith('.js') && file !== 'i18n.js') files.push('public/' + file);
  }
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|mjs)$/.test(entry.name) && entry.name !== 'i18n.ts') files.push(path);
    }
  };
  walk('src');
  walk('electron');
  assert.ok(files.length > 10);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2023, true,
      file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
    const offenders: string[] = [];
    const visit = (node: ts.Node) => {
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))
          && KOREAN.test(node.getText(source))) {
        offenders.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.deepEqual(offenders, [], file);
  }
});

test('language resolution order is setting then system locale, with SHIPQ_LANG first for server-side', () => {
  assert.equal(pickLanguage('ko', 'en-US'), 'ko');
  assert.equal(pickLanguage('en', 'ko-KR'), 'en');
  assert.equal(pickLanguage('system', 'ko-KR'), 'ko');
  assert.equal(pickLanguage('system', 'ko'), 'ko');
  assert.equal(pickLanguage('system', 'en-US'), 'en');
  assert.equal(pickLanguage('system', 'ja-JP'), 'en');
  assert.equal(pickLanguage('system', ''), 'en');
  assert.equal(pickLanguage(undefined, 'ko_KR.UTF-8'), 'ko');
  assert.equal(pickServerLanguage('system', 'ko_KR.UTF-8'), 'ko');

  const saved = process.env.SHIPQ_LANG;
  try {
    delete process.env.SHIPQ_LANG;
    configureLanguage('system', 'ko-KR');
    assert.equal(getLanguage(), 'ko');
    configureLanguage('system', 'en-US');
    assert.equal(getLanguage(), 'en');
    configureLanguage('ko', 'en-US');
    assert.equal(getLanguage(), 'ko');
    // SHIPQ_LANG은 저장된 설정보다 우선한다
    process.env.SHIPQ_LANG = 'en';
    configureLanguage('ko', 'ko-KR');
    assert.equal(getLanguage(), 'en');
    assert.equal(applySettingsLanguage('ko'), 'en');
    process.env.SHIPQ_LANG = 'ko';
    assert.equal(applySettingsLanguage('en'), 'ko');
    // 잘못된 SHIPQ_LANG 값은 무시한다
    process.env.SHIPQ_LANG = 'ja';
    configureLanguage('en', 'ko-KR');
    assert.equal(getLanguage(), 'en');
  } finally {
    if (saved === undefined) delete process.env.SHIPQ_LANG;
    else process.env.SHIPQ_LANG = saved;
    configureLanguage('system', systemLocaleFromEnv());
  }
});

test('systemLocaleFromEnv prefers LC_ALL over LC_MESSAGES over LANG', () => {
  assert.equal(systemLocaleFromEnv({ LC_ALL: 'ko_KR.UTF-8', LANG: 'en_US.UTF-8' } as NodeJS.ProcessEnv), 'ko_KR.UTF-8');
  assert.equal(systemLocaleFromEnv({ LC_MESSAGES: 'en_US.UTF-8', LANG: 'ko_KR.UTF-8' } as NodeJS.ProcessEnv), 'en_US.UTF-8');
  assert.equal(systemLocaleFromEnv({ LANG: 'ko_KR.UTF-8' } as NodeJS.ProcessEnv), 'ko_KR.UTF-8');
  // 실제 로케일이 잡히면 macOS 선호 언어를 읽지 않는다
  let called = 0;
  systemLocaleFromEnv({ LANG: 'en_US.UTF-8' } as NodeJS.ProcessEnv, () => { called += 1; return ''; });
  assert.equal(called, 0);
});

test('systemLocaleFromEnv falls back to macOS AppleLanguages when env is empty or C/POSIX', t => {
  if (process.platform !== 'darwin') return;
  const koList = () => '(\n    "ko-KR",\n    "en-KR"\n)';
  // LANG 없음: AppleLanguages 첫 항목을 읽는다
  assert.equal(systemLocaleFromEnv({} as NodeJS.ProcessEnv, koList), 'ko-KR');
  // C.UTF-8·POSIX도 언어 정보가 없으므로 같은 폴백을 탄다
  assert.equal(systemLocaleFromEnv({ LC_ALL: 'C.UTF-8' } as NodeJS.ProcessEnv, koList), 'ko-KR');
  assert.equal(systemLocaleFromEnv({ LANG: 'POSIX' } as NodeJS.ProcessEnv, koList), 'ko-KR');
  assert.equal(systemLocaleFromEnv({ LANG: 'C' } as NodeJS.ProcessEnv, koList), 'ko-KR');
  // AppleLanguages가 실패하면 AppleLocale을 읽는다
  const localeOnly = (command: string, args: string[]) => {
    if (args.includes('AppleLanguages')) throw new Error('missing key');
    return 'ko_KR\n';
  };
  assert.equal(systemLocaleFromEnv({} as NodeJS.ProcessEnv, localeOnly), 'ko-KR');
  // 둘 다 실패하면 실행을 막지 않고 빈 문자열(결과적으로 en)이다
  const failing = () => { throw new Error('no defaults'); };
  assert.equal(systemLocaleFromEnv({} as NodeJS.ProcessEnv, failing), '');
  // 다른 OS에서는 읽지 않는다
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  t.after(() => { if (original) Object.defineProperty(process, 'platform', original); });
  let called = 0;
  assert.equal(systemLocaleFromEnv({} as NodeJS.ProcessEnv, () => { called += 1; return 'ko-KR'; }), '');
  assert.equal(called, 0);
});

test('desktop settings store and validate language, and the read-only monitor still accepts it', async t => {
  const repo = new Repository(':memory:');
  const server = createReviewServer(repo, { readOnlyMonitor: true, systemLocale: 'en-US' });
  server.listen(0, listenHost);
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    repo.close();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://${listenHost}:${address.port}`;
  const send = (input: unknown) => fetch(base + '/api/settings/desktop', {
    method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } });

  for (const language of ['ko', 'en', 'system']) {
    const response = await send({ language });
    assert.equal(response.status, 200, language);
    assert.equal((await response.json() as { language: string }).language, language);
    assert.equal(repo.desktopSettings().language, language);
  }
  // language만 바꿔도 openAtLogin은 유지된다
  await send({ openAtLogin: true });
  await send({ language: 'en' });
  assert.deepEqual(repo.desktopSettings(), { openAtLogin: true, language: 'en' });
  await send({ openAtLogin: false });
  assert.deepEqual(repo.desktopSettings(), { openAtLogin: false, language: 'en' });
  for (const bad of [{ language: 'ja' }, { language: 5 }, { language: 'en', bogus: 1 }, {}, { language: null }]) {
    assert.equal((await send(bad)).status, 400, JSON.stringify(bad));
  }
  // GET /api/settings/general은 읽기 전용 모니터에서도 언어를 돌려준다
  const general = await (await fetch(base + '/api/settings/general')).json() as { language: string };
  assert.equal(general.language, 'en');
  t.after(() => configureLanguage('system', systemLocaleFromEnv()));
});

test('English labels render for the main screens through the shared UI helpers', () => {
  setPublicLanguage('en');
  try {
    assert.equal(ui.displayState({ slot: 'OCCUPIED', storeState: 'IN_REVIEW' }).label, 'In Review');
    assert.equal(ui.displayState({ slot: 'OCCUPIED', storeState: 'WAITING_FOR_REVIEW' }).label, 'Waiting for Review');
    assert.equal(ui.displayState({ slot: 'REJECTED', storeState: 'IN_REVIEW' }).label, 'Rejected');
    assert.equal(ui.displayState({ slot: 'FREE', storeState: 'READY_FOR_SALE' }).label, 'Open slot');
    assert.equal(ui.formatReviewElapsed(18), ui.formatReviewElapsed(18));
    assert.ok(!KOREAN.test(ui.formatReviewElapsed(53)));
    assert.ok(!KOREAN.test(ui.syncMessage({ lastOkAt: null, failCount: 0 })));
    assert.ok(!KOREAN.test(publicT('settings.kinds')));
    assert.ok(!KOREAN.test(publicT('guide.step1')));
    assert.ok(!KOREAN.test(publicT('tl.history')));
    assert.equal(publicT('metric.queue'), 'Queue');
  } finally {
    setPublicLanguage('ko');
  }
  // ko는 지금과 같은 글자다
  assert.equal(ui.displayState({ slot: 'OCCUPIED', storeState: 'IN_REVIEW' }).label, '심사 중');
  assert.equal(ui.formatReviewElapsed(18), '18시간째');
});

test('worker notifications come out in English when the language is en', async t => {
  const saved = process.env.SHIPQ_LANG;
  delete process.env.SHIPQ_LANG;
  configureLanguage('en', 'en-US');
  t.after(() => {
    if (saved === undefined) delete process.env.SHIPQ_LANG;
    else process.env.SHIPQ_LANG = saved;
    configureLanguage('system', systemLocaleFromEnv());
  });
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  repo.addApp({ slug: 'alphaapp-ios', platform: 'ios', bundleId: 'com.example.alphaapp', repoPath: '/repo', releaseType: 'MANUAL' });
  const seen: string[] = [];
  const notify: TickOptions['notify'] = async (_app, _warn, message) => { seen.push(message); };
  const sync = (snapshot: Snapshot) => tick(repo, { syncOnly: true, notify }, {
    async syncApp() { return snapshot; },
    async submitVersion() { throw Error(); },
  });
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1.2.0' });
  await sync({ slot: 'OCCUPIED', state: 'PENDING_DEVELOPER_RELEASE', version: '1.2.0' });
  assert.deepEqual(seen, ['alphaapp-ios passed review (pending release)']);
  await sync({ slot: 'FREE', state: 'READY_FOR_SALE', version: '1.2.0' });
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1.3.0' });
  await sync({ slot: 'REJECTED', state: 'REJECTED', version: '1.3.0' });
  assert.equal(seen.at(-1), 'alphaapp-ios was rejected, submission stopped');
});

test('CLI help and errors are English with SHIPQ_LANG=en and Korean with SHIPQ_LANG=ko', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-i18n-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (lang: string, ...args: string[]) => {
    try {
      const stdout = execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args],
        { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, SHIPQ_LANG: lang, SHIPQ_DB: join(dir, 'i18n.db') } });
      return { code: 0, out: stdout };
    } catch (error) {
      const failed = error as { status?: number; stdout?: string; stderr?: string };
      return { code: failed.status ?? 1, out: String(failed.stdout ?? '') + String(failed.stderr ?? '') };
    }
  };
  const enHelp = run('en', '--help');
  assert.equal(enHelp.code, 0);
  assert.match(enHelp.out, /Usage:/);
  assert.ok(!KOREAN.test(enHelp.out), 'help must be Korean-free in en');
  const koHelp = run('ko', '--help');
  assert.match(koHelp.out, /사용법:/);
  const enError = run('en', 'bogus-command');
  assert.equal(enError.code, 1);
  assert.match(enError.out, /Unknown command/);
  assert.ok(!KOREAN.test(enError.out));
  const koError = run('ko', 'bogus-command');
  assert.match(koError.out, /알 수 없는 명령/);
  // 설정이 ko여도 SHIPQ_LANG=en이 우선한다
  run('ko', 'apps', 'add', '--slug', 'demo', '--platform', 'ios', '--bundle-id', 'com.example.demo', '--repo-path', dir);
  const override = run('en', 'bogus-command');
  assert.match(override.out, /Unknown command/);
});
