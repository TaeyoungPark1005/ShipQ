// README용 스크린샷 생성기. 실행: node --import tsx scripts/readme-screenshots.mjs
// 임시 폴더에 가상 DB·가상 앱 저장소·가짜 자격 증명을 만들고, 임시 포트의 createReviewServer를
// 숨긴 Electron 창으로 찍는다. 실제 DB·키·실행 중인 앱은 건드리지 않는다.

import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(root, '.github', 'assets');

// ---------- PNG 인코더/디코더 (의존성 없이 알파 제거·메타데이터 제거·무손실 재압축) ----------
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
/** RGB 픽셀 함수로 PNG를 만든다. colorType 2, bit depth 8 */
function encodePng(width, height, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8bit, truecolor
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgb(x, y);
      const p = row + 1 + x * 3;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
/** Electron capturePage PNG(8bit, type 2/6, non-interlaced)를 RGB로 디코드한다 */
function decodePng(buf) {
  if (buf.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new Error('not_png');
  let pos = 8, width, height, type, interlace;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error('bit_depth_unsupported');
      type = data[9]; interlace = data[12];
    } else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  if (![2, 6].includes(type) || interlace !== 0) throw new Error(`png_type_${type}_interlace_${interlace}`);
  const bpp = type === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(width * height * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (filter === 1) line[i] = (line[i] + a) & 0xff;
      else if (filter === 2) line[i] = (line[i] + b) & 0xff;
      else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      } else if (filter !== 0) throw new Error(`filter_${filter}`);
    }
    for (let x = 0; x < width; x++) {
      const s = x * bpp, d = (y * width + x) * 3;
      out[d] = line[s]; out[d + 1] = line[s + 1]; out[d + 2] = line[s + 2];
    }
    prev = line;
  }
  return { width, height, rgb: out };
}
/** 행마다 최적 필터를 골라 알파 없는 PNG로 재압축한다 */
function reencodeOpaque(png) {
  const { width, height, rgb } = png;
  const stride = width * 3;
  const parts = [];
  for (let y = 0; y < height; y++) {
    const row = rgb.subarray(y * stride, (y + 1) * stride);
    const prev = y ? rgb.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    let bestFilter = 0, bestBuf = null, bestScore = Infinity;
    for (const filter of [0, 1, 2, 4]) {
      const trial = Buffer.alloc(stride);
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? row[i - 3] : 0;
        const b = prev[i];
        const c = i >= 3 ? prev[i - 3] : 0;
        let v = row[i];
        if (filter === 1) v = (v - a) & 0xff;
        else if (filter === 2) v = (v - b) & 0xff;
        else if (filter === 4) {
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = (v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
        }
        trial[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) { bestScore = score; bestFilter = filter; bestBuf = trial; }
    }
    parts.push(Buffer.from([bestFilter]), bestBuf);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(parts), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- 가상 아이콘 ----------
function hexColor(value) {
  return [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)];
}
function makeIcon(kind, color) {
  const size = 1024;
  const bg = hexColor(color);
  const cx = size / 2;
  const inCircle = (x, y, ccx, ccy, r) => (x - ccx) ** 2 + (y - ccy) ** 2 < r * r;
  return encodePng(size, size, (x, y) => {
    const white = [255, 255, 255];
    if (kind === 'crescent') {
      if (inCircle(x, y, cx, cx, 300) && !inCircle(x, y, cx + 130, cx - 110, 260)) return white;
    } else if (kind === 'waves') {
      for (const base of [380, 530, 680]) {
        const wave = base + Math.sin((x / size) * Math.PI * 3) * 55;
        if (y > wave - 42 && y < wave + 42) return white;
      }
    } else if (kind === 'mountain') {
      const peak = (px, base, half) => y > 300 && y < 300 + base && Math.abs(x - px) < (y - 300) * half / base * 1.1 && Math.abs(x - px) < half;
      if (peak(400, 460, 240) || peak(640, 400, 210)) return white;
    } else if (kind === 'donut') {
      if (inCircle(x, y, cx, cx, 290) && !inCircle(x, y, cx, cx, 130)) return white;
    }
    return bg;
  });
}

// ---------- 메인 ----------
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'shipq-readme-shots-')));
const electronBin = join(root, 'node_modules', '.bin', 'electron');
if (!existsSync(electronBin)) throw new Error('electron_not_installed');

function seed() {
  const home = join(tmp, 'home');
  const repos = join(tmp, 'repos');
  mkdirSync(home, { recursive: true });
  mkdirSync(repos, { recursive: true });

  // 가짜 자격 증명: 시작 가이드의 미설정 점이 뜨지 않게 한다. 값은 전부 가상이다
  mkdirSync(join(home, '.config', 'shipq'), { recursive: true });
  mkdirSync(join(home, '.appstoreconnect', 'private_keys'), { recursive: true });
  writeFileSync(join(home, '.config', 'shipq', 'asc-credentials.json'),
    JSON.stringify({ key_id: 'DEMO1234AB', issuer_id: '00000000-1111-2222-3333-444444444444' }));
  writeFileSync(join(home, '.appstoreconnect', 'private_keys', 'AuthKey_DEMO1234AB.p8'), 'demo-placeholder');
  for (const [name, email] of [['lumen-notes', 'lumen-demo@example.test'], ['tidepool', 'tidepool-demo@example.test']]) {
    mkdirSync(join(home, '.config', name), { recursive: true });
    writeFileSync(join(home, '.config', name, 'play-service-account.json'),
      JSON.stringify({ type: 'service_account', client_email: email, private_key: 'demo' }));
  }
  // MCP 빌드 표시용 가짜 프로젝트 루트
  mkdirSync(join(home, 'shipq-demo', 'dist', 'mcp'), { recursive: true });
  writeFileSync(join(home, 'shipq-demo', 'dist', 'mcp', 'index.js'), '// demo\n');

  // 가상 앱 저장소와 아이콘
  // 폴더명이 곧 화면의 묶음 이름표가 되므로 보기 좋은 대소문자로 둔다
  const products = {
    'Lumen Notes': ['crescent', '#4f5dd3'],
    'Tidepool': ['waves', '#0e9aa7'],
    'Trailmark': ['mountain', '#2e9e5b'],
    'Pocket Brew': ['donut', '#8c5a3b'],
  };
  for (const [name, [kind, color]] of Object.entries(products)) {
    const repo = join(repos, name);
    const iconset = join(repo, 'ios', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
    const mipmap = join(repo, 'app', 'src', 'main', 'res', 'mipmap-xxxhdpi');
    mkdirSync(iconset, { recursive: true });
    mkdirSync(mipmap, { recursive: true });
    const png = makeIcon(kind, color);
    writeFileSync(join(iconset, 'AppIcon-1024.png'), png);
    writeFileSync(join(mipmap, 'ic_launcher.png'), png);
  }

  return { home, repos };
}

function iso(ms) { return new Date(ms).toISOString(); }

function seedDb(dbPath, repos) {
  // 스키마는 제품의 Repository가 만들고, 데이터는 시각을 정확히 맞추기 위해 직접 넣는다
  process.env.SHIPQ_DB_PATH = dbPath;
  const now = Date.now();
  const H = 3_600_000, D = 24 * H;
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec('PRAGMA journal_mode=WAL');

  const insertApp = db.prepare(`INSERT INTO apps
    (slug,platform,bundleId,repoPath,releaseType,paused,slot,last_version,last_build,auto_submit,in_review_since,asc_app_id,last_store_state,last_sync_at,last_sync_ok_at,sync_fail_count,approved_at)
    VALUES (?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,0,?)`);
  const repo = name => join(repos, { 'lumen-notes': 'Lumen Notes', 'tidepool': 'Tidepool', 'trailmark': 'Trailmark', 'pocket-brew': 'Pocket Brew' }[name] ?? name);
  const syncAt = iso(now - 20_000);
  const apps = [
    // 심사 중 — 대표 앱: 승인된 대기열 2건과 심사 이력
    ['lumen-notes-ios', 'ios', 'com.example.lumennotes', repo('lumen-notes'), 'AFTER_APPROVAL', 'OCCUPIED', '2.4.0', '312', 1, iso(now - 21 * H), '6510000001', 'IN_REVIEW', null],
    // 빈 슬롯 — 출시돼 있는 macOS
    ['lumen-notes-macos', 'macos', 'com.example.lumennotes.mac', repo('lumen-notes'), 'AFTER_APPROVAL', 'FREE', '2.3.1', '88', 0, null, '6510000002', 'READY_FOR_DISTRIBUTION', null],
    // 심사 중 — Android
    ['lumen-notes-android', 'android', 'com.example.lumennotes.android', repo('lumen-notes'), 'AFTER_APPROVAL', 'OCCUPIED', '412 (2.4.0)', '412', 1, iso(now - 9 * H), null, 'IN_REVIEW', null],
    // 심사 대기 중
    ['tidepool-ios', 'ios', 'com.example.tidepool', repo('tidepool'), 'MANUAL', 'OCCUPIED', '1.9.0', '57', 0, iso(now - 34 * H), '6510000003', 'WAITING_FOR_REVIEW', null],
    // 리젝
    ['trailmark-ios', 'ios', 'com.example.trailmark', repo('trailmark'), 'AFTER_APPROVAL', 'REJECTED', '3.2.0', '140', 0, null, '6510000004', 'REJECTED', null],
    // 출시 대기
    ['pocket-brew-ios', 'ios', 'com.example.pocketbrew', repo('pocket-brew'), 'MANUAL', 'FREE', '1.4.0', '23', 0, null, '6510000005', 'PENDING_DEVELOPER_RELEASE', iso(now - 5 * H)],
  ];
  const ids = {};
  for (const [slug, platform, bundle, repoPath, release, slot, version, build, auto, since, ascId, store, approvedAt] of apps) {
    const result = insertApp.run(slug, platform, bundle, repoPath, release, slot, version, build, auto, since, ascId, store, syncAt, syncAt, approvedAt);
    ids[slug] = Number(result.lastInsertRowid);
  }
  db.prepare('UPDATE apps SET rejectionLatched=1 WHERE id=?').run(ids['trailmark-ios']);

  // 대표 앱 대기열: 제출된 현재 심사 건 + 승인된 대기 2건
  const insertQueue = db.prepare(`INSERT INTO queue(appId,version,build,notes,approved,position,status,preflight_status,preflight_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const notes = JSON.stringify({ en: 'Bug fixes and performance improvements.', ko: '버그 수정 및 성능 개선' });
  insertQueue.run(ids['lumen-notes-ios'], '2.4.0', '312', notes, 1, 1, 'submitted', 'ok', iso(now - 4 * D));
  insertQueue.run(ids['lumen-notes-ios'], '2.4.1', '313', notes, 1, 2, 'queued', 'ok', iso(now - 3 * D));
  insertQueue.run(ids['lumen-notes-ios'], '2.5.0', '320', notes, 1, 3, 'queued', null, null);
  insertQueue.run(ids['tidepool-ios'], '1.9.1', '58', notes, 0, 1, 'queued', null, null);

  // 심사 이력: 대표 앱은 통계가 나올 만큼, 나머지도 자연스럽게
  const insertCycle = db.prepare(`INSERT INTO review_cycles(appId,version,build,started_at,approved_at,ended_at,outcome,started_source)
    VALUES (?,?,?,?,?,?,?,?)`);
  const lumen = ids['lumen-notes-ios'];
  insertCycle.run(lumen, '2.2.9', '286', iso(now - 34 * D), iso(now - 34 * D + 18 * H), iso(now - 34 * D + 18 * H), 'approved', 'store');
  insertCycle.run(lumen, '2.3.0', '290', iso(now - 21 * D), null, iso(now - 21 * D + 30 * H), 'rejected', 'store');
  insertCycle.run(lumen, '2.3.1', '295', iso(now - 13 * D), iso(now - 13 * D + 26 * H), iso(now - 13 * D + 26 * H), 'approved', 'store');
  insertCycle.run(lumen, '2.3.2', '301', iso(now - 6 * D), iso(now - 6 * D + 20 * H), iso(now - 6 * D + 20 * H), 'approved', 'store');
  insertCycle.run(ids['tidepool-ios'], '1.8.0', '51', iso(now - 19 * D), iso(now - 19 * D + 30 * H), iso(now - 19 * D + 30 * H), 'approved', 'store');
  insertCycle.run(ids['trailmark-ios'], '3.1.0', '133', iso(now - 16 * D), iso(now - 16 * D + 24 * H), iso(now - 16 * D + 24 * H), 'approved', 'store');
  insertCycle.run(ids['pocket-brew-ios'], '1.3.0', '19', iso(now - 25 * D), iso(now - 25 * D + 22 * H), iso(now - 25 * D + 22 * H), 'approved', 'store');
  insertCycle.run(ids['lumen-notes-macos'], '2.3.1', '88', iso(now - 9 * D), iso(now - 9 * D + 16 * H), iso(now - 9 * D + 16 * H), 'approved', 'store');
  insertCycle.run(ids['lumen-notes-android'], '412 (2.4.0)', '412', iso(now - 9 * H), null, null, null, 'store');
  insertCycle.run(ids['pocket-brew-ios'], '1.4.0', '23', iso(now - 30 * H), iso(now - 5 * H), iso(now - 5 * H), 'approved', 'store');
  insertCycle.run(ids['tidepool-ios'], '1.9.0', '57', iso(now - 34 * H), null, null, null, 'store');
  insertCycle.run(ids['trailmark-ios'], '3.2.0', '140', iso(now - 3 * D), null, iso(now - 8 * H), 'rejected', 'store');
  insertCycle.run(lumen, '2.4.0', '312', iso(now - 21 * H), null, null, null, 'store');

  // 타임라인 이벤트
  const insertEvent = db.prepare('INSERT INTO events(at,kind,appId,queueId,detail) VALUES (?,?,?,?,?)');
  const ev = (ago, kind, slug, detail = '', queueId = null) =>
    insertEvent.run(iso(now - ago), kind, slug ? ids[slug] : null, queueId, detail);
  const qstmt = db.prepare('SELECT id FROM queue WHERE appId=? AND build=?');
  const qid = { get: (a, b) => qstmt.get(a, b)?.id };
  const submitted = qid.get(ids['lumen-notes-ios'], '312');
  const q313 = qid.get(ids['lumen-notes-ios'], '313');
  const q320 = qid.get(ids['lumen-notes-ios'], '320');
  db.prepare('INSERT INTO events(at,kind,appId,queueId,detail) VALUES (?,?,?,?,?)')
    .run(iso(now - 20 * D), 'app_added', ids['lumen-notes-ios'], null, '');
  ev(6 * D, 'slot_changed', 'lumen-notes-ios', 'OCCUPIED:FREE');
  ev(4 * D, 'queue_added', 'lumen-notes-ios', '', submitted);
  ev(4 * D, 'queue_approve', 'lumen-notes-ios', '', submitted);
  ev(3 * D + 2 * H, 'queue_added', 'lumen-notes-ios', '', q313);
  ev(3 * D + 2 * H, 'queue_approve', 'lumen-notes-ios', '', q313);
  ev(2 * D, 'queue_added', 'lumen-notes-ios', '', q320);
  ev(2 * D, 'queue_approve', 'lumen-notes-ios', '', q320);
  ev(34 * H, 'slot_changed', 'tidepool-ios', 'FREE:OCCUPIED');
  ev(30 * H, 'notified', 'lumen-notes-ios', 'auto_submit_ok');
  ev(22 * H, 'submit_started', 'lumen-notes-ios', '', submitted);
  ev(21 * H, 'submit_confirmed', 'lumen-notes-ios', '', submitted);
  ev(21 * H, 'slot_changed', 'lumen-notes-ios', 'FREE:OCCUPIED', submitted);
  ev(9 * H, 'slot_changed', 'lumen-notes-android', 'FREE:OCCUPIED');
  ev(8 * H, 'slot_changed', 'trailmark-ios', 'OCCUPIED:REJECTED');
  ev(8 * H, 'notified', 'trailmark-ios', 'rejected');
  ev(5 * H, 'slot_changed', 'pocket-brew-ios', 'OCCUPIED:FREE');
  ev(5 * H, 'notified', 'pocket-brew-ios', 'approved');

  db.prepare('UPDATE worker SET lastTickAt=?,mode=?,result=? WHERE id=1').run(iso(now - 25_000), 'sync', 'ok');
  db.close();
  return ids;
}

// ---------- Electron 하니스 ----------
function writeHarness(file) {
  writeFileSync(file, `
import { app, BrowserWindow, nativeTheme } from 'electron';
import { writeFileSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.dock?.hide();

const jobs = JSON.parse(readFileSync(process.env.SHIPQ_SHOT_JOBS, 'utf8'));
const dbPath = process.env.SHIPQ_SHOT_DB;

function iso(ms) { return new Date(ms).toISOString(); }
function touchSync() {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.prepare('UPDATE apps SET last_sync_at=?,last_sync_ok_at=?').run(iso(Date.now() - 15000), iso(Date.now() - 15000));
  db.prepare('UPDATE worker SET lastTickAt=? WHERE id=1').run(iso(Date.now() - 20000));
  db.close();
}
function setLanguage(language) {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('desktop_settings',?)")
    .run(JSON.stringify({ openAtLogin: false, language }));
  db.close();
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(contents, expression, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await contents.executeJavaScript(expression)) return true;
    } catch { /* frame not ready yet */ }
    await sleep(250);
  }
  return false;
}

function createWindow() {
  // 완전히 투명한 창: 화면에는 아무것도 보이지 않지만 합성기가 그려 capturePage가 동작한다
  // (show:false나 offscreen은 macOS에서 UnknownVizError로 캡처가 실패한다)
  const win = new BrowserWindow({
    width: 1240, height: 840, show: false, frame: false, opacity: 0,
    resizable: false, backgroundColor: '#191a1e', skipTaskbar: true, focusable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win.show());
  return win;
}

async function shoot(win, job) {
  touchSync();
  setLanguage(job.language);
  nativeTheme.themeSource = 'dark';
  win.setContentSize(job.width, job.height);
  await win.loadURL(job.url);
  // 캡처할 때만 스크롤바를 숨긴다. macOS 겹침 스크롤바처럼 보이게 하는 촬영용 주입이며 제품 CSS는 그대로다
  await win.webContents.insertCSS('::-webkit-scrollbar{display:none!important}');
  const ready = await waitFor(win.webContents, job.ready);
  if (!ready) console.error('not_ready: ' + job.out);
  if (job.click) {
    await win.webContents.executeJavaScript(job.click);
    await waitFor(win.webContents, job.afterClick ?? 'true', 10000);
  }
  await sleep(1200);
  const image = await win.webContents.capturePage();
  writeFileSync(job.out, image.toPNG());
  console.log('captured ' + job.out);
}

app.whenReady().then(async () => {
  try {
    const win = createWindow();
    for (const job of jobs) await shoot(win, job);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
`);
}

async function main() {
  const { home, repos } = seed();
  process.env.HOME = home;
  const dbPath = join(tmp, 'shipq-demo.db');

  // 스키마 생성은 제품 코드 그대로
  const { Repository } = await import('../src/db/repository.ts');
  const { createReviewServer } = await import('../src/server/index.ts');
  const repo = new Repository(dbPath);
  repo.close();
  seedDb(dbPath, repos);

  const server = createReviewServer(new Repository(dbPath), {
    projectRoot: join(home, 'shipq-demo'),
    systemLocale: 'en-US',
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`server: ${base}`);

  mkdirSync(OUT, { recursive: true });
  const jobs = [];
  for (const language of ['en', 'ko']) {
    jobs.push({
      language, url: base + '/', out: join(tmp, `dashboard-${language}.raw.png`),
      width: 1240, height: 840,
      ready: `document.querySelectorAll('#app-nav .lrow').length >= 6`,
      click: `[...document.querySelectorAll('#app-nav .lrow')].find(r => (r.title || '').startsWith('lumen-notes-ios'))?.click(), true`,
      afterClick: `document.querySelectorAll('.cycles li').length >= 4 && document.querySelectorAll('.qr').length >= 2 && [...document.images].every(i => i.complete)`,
    });
    jobs.push({
      language, url: base + '/popover.html', out: join(tmp, `popover-${language}.raw.png`),
      width: 420, height: 600,
      ready: `document.querySelectorAll('.pr').length >= 7 && [...document.images].every(i => i.complete)`,
    });
  }
  const jobsFile = join(tmp, 'jobs.json');
  writeFileSync(jobsFile, JSON.stringify(jobs));
  const harness = join(tmp, 'harness.mjs');
  writeHarness(harness);

  const status = await new Promise((resolve, reject) => {
    const child = spawn(electronBin, [harness], {
      env: { ...process.env, HOME: home, SHIPQ_SHOT_JOBS: jobsFile, SHIPQ_SHOT_DB: dbPath, XDG_CONFIG_HOME: join(tmp, 'xdg') },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const killer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('electron_timeout')); }, 240_000);
    child.on('error', reject);
    child.on('exit', code => { clearTimeout(killer); resolve(code); });
  });
  if (status !== 0) throw new Error(`electron_failed_${status}`);

  // 알파 제거·메타데이터 제거·무손실 재압축
  for (const job of jobs) {
    const name = job.out.split('/').pop().replace('.raw.png', '.png');
    const finalPath = join(OUT, name);
    const opaque = reencodeOpaque(decodePng(readFileSyncRaw(job.out)));
    writeFileSync(finalPath, opaque);
    console.log(`${name}: ${(opaque.length / 1024).toFixed(0)} KB`);
  }

  server.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log('done');
}

import { readFileSync } from 'node:fs';
function readFileSyncRaw(path) { return readFileSync(path); }

main().catch(error => {
  console.error(error);
  console.error('tmp preserved: ' + tmp);
  process.exit(1);
});
