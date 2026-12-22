import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
// @ts-expect-error 브라우저용 순수 ESM 모듈(타입 선언 없음)
import * as ui from '../public/ui.js';

type App = { id: number; slug: string; platform: string; slot: string; repoPath?: string };
const app = (id: number, slug: string, platform: string, slot: string, repoPath?: string): App => ({ id, slug, platform, slot, repoPath });

// 실제 등록된 4개 앱과 같은 모양
const registered = [
  app(1, 'alphaapp-ios', 'ios', 'FREE', '/Users/me/Projects/AlphaApp'),
  app(2, 'alphaapp-android', 'android', 'OCCUPIED', '/Users/me/Projects/AlphaApp'),
  app(3, 'lensdemo-ios', 'ios', 'FREE', '/Users/me/Projects/CameraRepo'),
  app(4, 'lensdemo-android', 'android', 'UNKNOWN', '/Users/me/Projects/CameraRepo'),
];
const slugs = (list: App[]) => list.map(entry => entry.slug);

test('group key strips the platform suffix and ignores the repo folder name', () => {
  assert.equal(ui.appGroupKey(registered[0]), 'alphaapp');
  assert.equal(ui.appGroupKey(registered[3]), 'lensdemo');
  assert.equal(ui.appGroupKey(app(9, 'Foo-MACOS', 'macos', 'FREE')), 'foo');
  assert.equal(ui.appGroupKey(app(9, 'ios-tools', 'ios', 'FREE')), 'ios-tools');
  // 슬러그가 비면 저장소 폴더명, 둘 다 없으면 id로 따로 둔다
  assert.equal(ui.appGroupKey(app(9, '', 'ios', 'FREE', '/x/My App/')), 'myapp');
  assert.equal(ui.appGroupKey({ id: 7 }), 'app-7');
});

test('group label keeps the folder casing only when it matches the key', () => {
  assert.equal(ui.appGroupLabel('alphaapp', registered.slice(0, 2)), 'AlphaApp');
  assert.equal(ui.appGroupLabel('lensdemo', registered.slice(2)), 'Lensdemo');
  assert.equal(ui.appGroupLabel('store-review', []), 'Store Review');
  assert.equal(ui.appGroupLabel('alphaapp'), 'Alphaapp');
});

test('registered apps form exactly two project groups in iOS, macOS, Android order', () => {
  const groups = ui.groupApps(registered);
  assert.deepEqual(groups.map((group: { key: string }) => group.key), ['alphaapp', 'lensdemo']);
  assert.deepEqual(groups.map((group: { label: string }) => group.label), ['AlphaApp', 'Lensdemo']);
  assert.deepEqual(slugs(groups[0].apps), ['alphaapp-ios', 'alphaapp-android']);
  assert.deepEqual(slugs(groups[1].apps), ['lensdemo-ios', 'lensdemo-android']);

  const mixed = ui.groupApps([app(1, 'x-android', 'android', 'FREE'), app(2, 'x-macos', 'macos', 'FREE'), app(3, 'x-ios', 'ios', 'FREE')]);
  assert.deepEqual(slugs(mixed[0].apps), ['x-ios', 'x-macos', 'x-android']);
});

test('groups sort by their most urgent slot, then by name', () => {
  const list = [
    app(1, 'alpha-ios', 'ios', 'FREE'),
    app(2, 'bravo-ios', 'ios', 'UNKNOWN'),
    app(3, 'charlie-ios', 'ios', 'FREE'),
    app(4, 'charlie-android', 'android', 'REJECTED'),
    app(5, 'delta-ios', 'ios', 'OCCUPIED'),
    app(6, 'echo-ios', 'ios', 'FREE'),
    app(7, '가나-ios', 'ios', 'FREE'),
  ];
  // 이름순은 한국어 정렬 규칙(한글 → 영문)
  assert.deepEqual(ui.groupApps(list).map((group: { key: string }) => group.key), ['charlie', 'delta', 'bravo', '가나', 'alpha', 'echo']);
  assert.deepEqual(ui.groupApps([]), []);
  assert.deepEqual(ui.groupApps(undefined), []);
});

test('status mode keeps slot priority, then name', () => {
  const list = [
    app(1, 'b-ios', 'ios', 'FREE'),
    app(2, 'a-ios', 'ios', 'FREE'),
    app(3, 'z-ios', 'ios', 'OCCUPIED'),
    app(4, 'y-ios', 'ios', 'UNKNOWN'),
    app(5, 'x-ios', 'ios', 'REJECTED'),
    app(6, 'w-ios', 'ios', 'WEIRD'),
  ];
  assert.deepEqual(slugs(ui.sortAppsByStatus(list)), ['x-ios', 'y-ios', 'z-ios', 'a-ios', 'b-ios', 'w-ios']);
  assert.deepEqual(slugs(ui.orderApps(list, 'status')), slugs(ui.sortAppsByStatus(list)));
  // 입력 배열은 바꾸지 않는다
  assert.equal(list[0].slug, 'b-ios');
});

test('flattened project order is what keyboard navigation walks', () => {
  assert.deepEqual(slugs(ui.orderApps(registered)), ['alphaapp-ios', 'alphaapp-android', 'lensdemo-ios', 'lensdemo-android']);
  assert.deepEqual(slugs(ui.orderApps(registered, 'project')), slugs(ui.orderApps(registered)));
  assert.deepEqual(ui.SORT_MODES, ['project', 'status']);
});

test('sidebar and popover render from the shared ordering helpers', async () => {
  const read = (file: string) => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
  const [script, popover, html] = await Promise.all([read('app.js'), read('popover.js'), read('index.html')]);
  // 목록은 화면 순서(orderApps)대로 그리고, 방향키도 같은 목록을 걷는다
  assert.match(script, /const visible = listedApps\(\);/);
  assert.match(script, /orderApps\(filteredApps\(\), state\.sort\)/);
  assert.match(script, /localStorage\.setItem\(SORT_KEY, value\)/);
  assert.match(script, /\['project', t\('sort\.project'\)/);
  assert.match(script, /\['status', t\('sort\.status'\)/);
  const { catalogs } = await import('../public/i18n.js') as { catalogs: { ko: Record<string, string> } };
  assert.equal(catalogs.ko['sort.project'], '앱별');
  assert.equal(catalogs.ko['sort.status'], '상태별');
  assert.match(html, /id="sort-seg"/);
  assert.match(popover, /groupApps\(apps\)/);
  assert.doesNotMatch(script + popover, /SLOT_ORDER\[/);
});
