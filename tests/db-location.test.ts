import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DatabaseLocationError, resolveDatabaseLocation, shipqConfigPath, standardDatabasePath } from '../src/db/location.js';
import { Repository } from '../src/db/repository.js';
import { setLanguage } from '../src/i18n.js';

function temp(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function touch(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'db');
}
function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

test('database location honors SHIPQ_DB_PATH, SHIPQ_DB, then config databasePath', t => {
  const home = temp(t, 'shipq-location-priority-');
  const configured = join(home, 'configured.db');
  touch(configured);
  mkdirSync(join(home, '.config', 'shipq'), { recursive: true });
  writeFileSync(shipqConfigPath(home), JSON.stringify({ databasePath: configured }));
  const env = { HOME: home, SHIPQ_DB: '/legacy.db', SHIPQ_DB_PATH: '/explicit.db' };
  assert.equal(resolveDatabaseLocation({ env, home, checkoutRoot: null }).path, '/explicit.db');
  delete env.SHIPQ_DB_PATH;
  assert.equal(resolveDatabaseLocation({ env, home, checkoutRoot: null }).path, '/legacy.db');
  delete env.SHIPQ_DB;
  const result = resolveDatabaseLocation({ env, home, checkoutRoot: null });
  assert.equal(result.path, configured);
  assert.equal(result.source, 'config');
});

test('database location chooses the platform standard path without creating it', t => {
  const home = temp(t, 'shipq-location-standard-');
  const result = resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: null });
  assert.equal(result.source, 'standard');
  assert.equal(result.path, join(home, 'Library', 'Application Support', 'ShipQ', 'shipq.db'));
  assert.equal(existsSync(dirname(result.path)), false);
  assert.equal(standardDatabasePath(home, 'linux', {}), join(home, '.local', 'share', 'shipq', 'shipq.db'));
  assert.equal(standardDatabasePath(home, 'linux', { XDG_DATA_HOME: '/xdg' }), join('/xdg', 'shipq', 'shipq.db'));
  assert.equal(standardDatabasePath(home, 'win32', { APPDATA: 'C:\\AppData' }), join('C:\\AppData', 'ShipQ', 'shipq.db'));
});

test('checkout database is adopted in place and the config pointer preserves other keys atomically', t => {
  const home = temp(t, 'shipq-location-adopt-home-');
  const checkout = temp(t, 'shipq-location-adopt-checkout-');
  const checkoutDb = join(checkout, '.data', 'shipq.db');
  touch(checkoutDb);
  mkdirSync(join(home, '.config', 'shipq'), { recursive: true });
  writeFileSync(shipqConfigPath(home), JSON.stringify({ theme: 'dark', nested: { keep: true } }));
  const result = resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: checkout });
  assert.equal(result.source, 'checkout');
  assert.equal(result.path, checkoutDb);
  assert.deepEqual(JSON.parse(readFileSync(shipqConfigPath(home), 'utf8')), {
    theme: 'dark', nested: { keep: true }, databasePath: checkoutDb,
  });
  assert.equal(mode(shipqConfigPath(home)), 0o600);
  assert.equal(mode(join(home, '.config', 'shipq')), 0o700);
});

test('legacy checkout database is migrated by the existing consistent copy then adopted in place', t => {
  const home = temp(t, 'shipq-location-legacy-home-');
  const checkout = temp(t, 'shipq-location-legacy-checkout-');
  const data = join(checkout, '.data');
  mkdirSync(data, { recursive: true });
  const legacy = join(data, 'srq.db');
  const repo = new Repository(legacy);
  repo.addApp({ slug: 'legacy', platform: 'ios', bundleId: 'test.legacy', repoPath: '/repo' });
  repo.close();
  const result = resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: checkout });
  const target = join(data, 'shipq.db');
  assert.equal(result.path, target);
  assert.equal(existsSync(legacy), true);
  assert.equal(existsSync(target), true);
  const migrated = new Repository(target);
  t.after(() => migrated.close());
  assert.equal(migrated.apps()[0]?.slug, 'legacy');
  assert.equal(JSON.parse(readFileSync(shipqConfigPath(home), 'utf8')).databasePath, target);
});

test('standard and checkout databases together stop with an explanatory conflict', t => {
  const home = temp(t, 'shipq-location-conflict-home-');
  const checkout = temp(t, 'shipq-location-conflict-checkout-');
  const standard = standardDatabasePath(home);
  const checkoutDb = join(checkout, '.data', 'shipq.db');
  touch(standard);
  touch(checkoutDb);
  setLanguage('en');
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: checkout }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.equal(error.code, 'database_location_conflict');
    assert.match(error.message, new RegExp(standard.replaceAll(/[\^$.*+?()[\]{}|]/g, '\$&')));
    assert.match(error.message, /checkout:/);
    assert.match(error.message, /databasePath/);
    assert.doesNotMatch(error.message, /remove|delete/i);
    return true;
  });
  setLanguage('ko');
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: checkout }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.match(error.message, /표준:/);
    assert.match(error.message, /저장소:/);
    assert.doesNotMatch(error.message, /삭제|지우/);
    return true;
  });
  assert.equal(existsSync(shipqConfigPath(home)), false);
});

test('missing configured database target, broken config and relative databasePath are errors', t => {
  const home = temp(t, 'shipq-location-config-errors-');
  mkdirSync(join(home, '.config', 'shipq'), { recursive: true });
  const config = shipqConfigPath(home);
  setLanguage('en');
  writeFileSync(config, JSON.stringify({ databasePath: join(home, 'missing.db') }));
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: null }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.equal(error.code, 'database_config_target_missing');
    assert.match(error.message, /will not silently create an empty replacement/);
    assert.doesNotMatch(error.message, /remove|delete/i);
    return true;
  });
  assert.equal(existsSync(join(home, 'missing.db')), false);
  writeFileSync(config, '{broken');
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: null }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.match(error.message, /not valid JSON/);
    assert.doesNotMatch(error.message, /remove|delete/i);
    return true;
  });
  writeFileSync(config, JSON.stringify({ databasePath: 'relative/shipq.db' }));
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: null }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.match(error.message, /absolute path/);
    assert.doesNotMatch(error.message, /remove|delete/i);
    return true;
  });
  setLanguage('ko');
  writeFileSync(config, '{broken');
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: null }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.match(error.message, /올바른 JSON/);
    assert.match(error.message, /절대 경로로 고쳐 주세요/);
    assert.doesNotMatch(error.message, /삭제|지우/);
    return true;
  });
  writeFileSync(config, JSON.stringify({ databasePath: join(home, 'missing.db') }));
  assert.throws(() => resolveDatabaseLocation({ env: { HOME: home }, home, checkoutRoot: null }), (error: unknown) => {
    assert.ok(error instanceof DatabaseLocationError);
    assert.match(error.message, /빈 데이터베이스를 조용히 새로 만들지 않습니다/);
    assert.doesNotMatch(error.message, /삭제|지우/);
    return true;
  });
});
