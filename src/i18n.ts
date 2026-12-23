import { execFileSync } from 'node:child_process';
// 서버·워커·CLI·Electron이 함께 쓰는 ko/en 카탈로그. 한국어 문구는 기존과 같은 글자를 유지한다
// 언어 결정: SHIPQ_LANG(ko|en) 최우선 → settings 테이블의 language('system'|'ko'|'en') → 기기 언어(한국어면 ko, 그 밖은 en)
const ko = {
  'http.hostMismatch': 'Host가 로컬 대시보드 주소와 다릅니다.',
  'http.foreignOrigin': '다른 출처에서 보낸 요청입니다.',
  'http.badPath': '요청 경로가 잘못되었습니다.',
  'http.jsonRequired': 'JSON 요청이 필요합니다.',
  'http.tooLarge': '요청이 너무 큽니다.',
  'http.badJson': 'JSON 형식이 잘못되었습니다.',
  'http.objectRequired': 'JSON 객체가 필요합니다.',
  'http.unsupportedField': '지원하지 않는 요청 필드입니다.',
  'http.idPositive': 'ID는 양의 정수여야 합니다.',
  'http.processingFailed': '서버에서 요청을 처리하지 못했습니다.',
  'http.consoleFailed': 'ShipQ HTTP 요청 처리 실패',
  'http.monitorUnsupported': '모니터에서는 지원하지 않는 요청입니다.',
  'http.oneIdentifier': '앱 식별자는 하나만 지정하세요.',
  'http.discoveryRootInvalid': '탐지 폴더는 4096자 이하의 비어 있지 않은 문자열이어야 합니다.',
  'http.desktopNoLive': '데스크톱에서는 실제 제출을 지원하지 않습니다.',
  'http.liveFlags': '실제 실행에는 dryRun: false와 live: true를 함께 지정하세요.',
  'http.pausedBoolean': 'paused는 불리언이어야 합니다.',
  'http.notFound': '경로를 찾을 수 없습니다.',

  'notify.syncFailing': '{slug} 스토어 상태 조회 실패 · {code}',
  'notify.withdrawn': '{slug} 심사가 직접 철회되어 제출을 멈췄습니다',
  'notify.rejected': '{slug} 심사가 리젝되어 제출을 멈췄습니다',
  'notify.approvedPending': '{slug} 심사가 통과되었습니다 (출시 대기)',
  'notify.approvedFree': '{slug} 심사가 완료되어 슬롯이 비었습니다',
  'notify.stalled': '{slug} 심사가 {hours}시간째 진행 중입니다',
  'notify.pendingRelease': '{slug} 승인 후 {hours}시간째 출시 대기 중입니다',
  'notify.submissionInterrupted': '{slug} 제출 도중 종료됨 · 결과 확인 필요',
  'notify.submissionCheck': '{slug} 제출 결과 확인 필요',
  'notify.autoSubmitFailed': '{slug} 자동 제출 실패',
  'notify.autoSubmitFailedCheck': '{slug} 자동 제출 실패 · 제출 결과 확인 필요',
  'notify.autoSubmitDone': '{slug} 자동 제출 완료',
  'notify.test': 'ShipQ 심사 통과 테스트 알림입니다',

  'discover.rootRequired': '탐지할 프로젝트 상위 폴더를 알려 주세요. CLI는 shipq apps discover --root <폴더>, MCP는 root 인자, 환경변수는 SHIPQ_PROJECTS_ROOT를 사용할 수 있습니다.',
  'discover.rootNotFound': '탐지 폴더가 없거나 폴더가 아닙니다: {path}. 폴더 위치를 확인하고 다시 지정해 주세요.',
  'discover.rootUnreadable': '탐지 폴더를 읽을 수 없습니다: {path}. 폴더 권한을 확인해 주세요.',

  'db.configInvalidJson': 'ShipQ 데이터베이스 설정이 올바른 JSON이 아닙니다: {configPath}\ndatabasePath를 실제 데이터베이스 파일의 절대 경로로 고쳐 주세요',
  'db.configInvalidShape': 'ShipQ 데이터베이스 설정의 최상위 값은 객체여야 합니다: {configPath}\ndatabasePath를 실제 데이터베이스 파일의 절대 경로로 고쳐 주세요',
  'db.configInvalidPath': 'ShipQ 데이터베이스 설정의 databasePath는 절대 경로여야 합니다: {configPath}\ndatabasePath를 실제 데이터베이스 파일의 절대 경로로 고쳐 주세요',
  'db.configTargetMissing': 'ShipQ 데이터베이스 설정이 없는 파일을 가리킵니다: {databasePath}\n파일을 복원하거나 {configPath}의 databasePath를 실제 데이터베이스 파일의 절대 경로로 고쳐 주세요\nShipQ는 빈 데이터베이스를 조용히 새로 만들지 않습니다',
  'db.locationConflict': 'ShipQ 데이터베이스가 두 곳에 있어 어느 쪽을 쓸지 추측하지 않습니다:\n- 표준: {standardPath}\n- 저장소: {checkoutPath}\n{configPath}의 databasePath를 올바른 절대 경로로 지정한 뒤 ShipQ를 다시 시작하세요',
  'db.checkoutMigrationTarget': '저장소 데이터베이스 이전 대상을 준비하지 못했습니다: {checkoutPath}',

  'launchd.macosOnly': 'launchd 상태 조회는 macOS에서만 지원합니다.',
  'launchd.statusFailed': 'launchd 상태를 조회하지 못했습니다 (종료 코드 {code}).',
  'launchd.noExitCode': '없음',

  'cli.help': `사용법:
  shipq apps discover [--root 폴더] | list
  shipq apps add --slug SLUG --platform ios|macos|android --repo-path PATH
    (--bundle-id ID | --package-name ID) [--release-type AFTER_APPROVAL|MANUAL] [--play-key-path PATH]
  shipq apps update ID [--auto-submit true|false] [--play-key-path PATH]
    (--play-key-path에 빈 문자열을 주면 앱별 Play 키 경로를 해제)
  shipq webhook set HTTPS_URL | clear
  shipq apps pause | resume ID
  shipq queue add --app-id ID --version VERSION --build BUILD [--notes '{"ko":"…"}']
    [--keep-queued] [--companion-tracks '{"wear:production":"1009"}']
    (기본: 같은 앱의 대기 중인 이전 항목은 취소하고 새 항목이 1순위, --keep-queued면 뒤에 쌓음)
  shipq queue set-companions ID '{"wear:production":"1009"}'
  shipq lock status | clear --confirm
  shipq queue resolve ID --as not-submitted|complete --confirm
  shipq queue check [itemId]
  shipq queue list
  shipq queue approve | unapprove | cancel ID
  shipq queue reorder ID POSITION
  shipq sync [--app-id ID]
  shipq tick [--dry-run | --live] [--periodic]
  shipq serve
  shipq launchd render [--dry-run | --live] | status
`,
  'cli.badArgs': '명령 인수가 잘못되었습니다. shipq --help를 확인하세요.',
  'cli.positiveInt': '{label}: 양의 정수가 필요합니다.',
  'cli.valueRequired': '{label} 값이 필요합니다.',
  'cli.platformInvalid': '--platform은 ios, macos, android 중 하나여야 합니다.',
  'cli.identifierMismatch': 'Android는 --package-name, iOS와 macOS는 --bundle-id를 사용하세요.',
  'cli.jsonObject': '{flag}는 {hint} JSON 객체여야 합니다.',
  'cli.notesHint': '로케일과 문구를 담은',
  'cli.companionsHint': '트랙과 versionCode를 담은',
  'cli.renderExclusive': 'shipq launchd render에는 --dry-run 또는 --live 중 하나만 지정하세요.',
  'cli.launchdSubcommand': 'shipq launchd render | status 중 하나를 지정하세요.',
  'cli.discoverRootOnly': 'shipq apps discover에는 --root만 지정할 수 있습니다.',
  'cli.updateNeedsFlags': '--auto-submit 또는 --play-key-path가 필요합니다.',
  'cli.unknownApps': '알 수 없는 apps 명령입니다. shipq --help를 확인하세요.',
  'cli.unknownQueue': '알 수 없는 queue 명령입니다. shipq --help를 확인하세요.',
  'cli.tickFlags': 'shipq tick에는 --dry-run 또는 --live 중 하나만 지정하고 --periodic을 덧붙일 수 있습니다.',
  'cli.unknownCommand': '알 수 없는 명령입니다. shipq --help를 확인하세요.',
  'cli.failed': '명령 실행에 실패했습니다.',
  'cli.appId': '앱 ID',
  'cli.queueId': '대기열 ID',
  'cli.position': '순서',

  'tray.open': '대시보드 열기',
  'tray.syncNow': '지금 동기화',
  'tray.pauseAll': '전역 일시정지',
  'tray.quit': 'ShipQ 종료',
  'runtime.summary': '심사 중 {occupied} · 빈 슬롯 {free} · 리젝 {rejected} · 확인 안 됨 {unchecked} · {state}',
  'runtime.paused': '전역 일시정지',
  'runtime.running': '실행 중',

  'electron.loginItemFailed': 'ShipQ 로그인 항목 설정 실패',
  'electron.externalLinkFailed': '외부 링크 열기 실패',
  'electron.workerFailed': 'ShipQ 워커 실행 실패',
  'electron.startupFailed': 'ShipQ 시작 실패:',

  // DB에 저장되는 고정 안내 문구. 저장된 한국어 문장은 언어와 무관하게 그대로 둔다(화면에서는 알려진 문장만 번역한다)
  'guidance.playPermission': 'Play Console에서 이 서비스 계정에 해당 앱의 앱 정보 보기·출시 관리 권한을 부여해야 합니다',
  'guidance.sharedPlayAccount': '여러 앱이 같은 Play 서비스 계정 키를 공유합니다. 앱별 전용 계정이나 ShipQ 공용 계정으로 분리하고, Play Console에서 각 앱의 앱 정보 보기·출시 관리 권한을 확인하세요',
};

const en: Record<keyof typeof ko, string> = {
  'http.hostMismatch': 'Host does not match the local dashboard address',
  'http.foreignOrigin': 'Request sent from another origin',
  'http.badPath': 'Invalid request path',
  'http.jsonRequired': 'JSON request required',
  'http.tooLarge': 'Request too large',
  'http.badJson': 'Malformed JSON',
  'http.objectRequired': 'JSON object required',
  'http.unsupportedField': 'Unsupported request field',
  'http.idPositive': 'ID must be a positive integer',
  'http.processingFailed': 'The server could not process the request',
  'http.consoleFailed': 'ShipQ HTTP request handling failed',
  'http.monitorUnsupported': 'The monitor does not support this request',
  'http.oneIdentifier': 'Specify only one app identifier',
  'http.discoveryRootInvalid': 'Discovery folder must be a non-empty string of at most 4096 characters',
  'http.desktopNoLive': 'The desktop app does not support live submission',
  'http.liveFlags': 'Live runs need dryRun: false and live: true together',
  'http.pausedBoolean': 'paused must be a boolean',
  'http.notFound': 'Path not found',

  'notify.syncFailing': '{slug} store state check failed · {code}',
  'notify.withdrawn': '{slug} review was withdrawn, submission stopped',
  'notify.rejected': '{slug} was rejected, submission stopped',
  'notify.approvedPending': '{slug} passed review (pending release)',
  'notify.approvedFree': '{slug} review finished, slot is open',
  'notify.stalled': '{slug} has been in review for {hours}h',
  'notify.pendingRelease': '{slug} approved {hours}h ago, still pending release',
  'notify.submissionInterrupted': '{slug} submission interrupted · check the result',
  'notify.submissionCheck': '{slug} submission needs a result check',
  'notify.autoSubmitFailed': '{slug} auto-submit failed',
  'notify.autoSubmitFailedCheck': '{slug} auto-submit failed · check the result',
  'notify.autoSubmitDone': '{slug} auto-submit complete',
  'notify.test': 'ShipQ review passed test notification',

  'discover.rootRequired': 'Tell ShipQ which parent folder to scan. Use shipq apps discover --root <folder> in the CLI, the root argument in MCP, or the SHIPQ_PROJECTS_ROOT environment variable',
  'discover.rootNotFound': 'Discovery folder is missing or not a folder: {path}. Check the location and try again',
  'discover.rootUnreadable': 'Cannot read the discovery folder: {path}. Check folder permissions',

  'db.configInvalidJson': 'ShipQ database config is not valid JSON: {configPath}\nSet databasePath to the absolute path of the real database file',
  'db.configInvalidShape': 'ShipQ database config must contain an object at the top level: {configPath}\nSet databasePath to the absolute path of the real database file',
  'db.configInvalidPath': 'databasePath in the ShipQ database config must be an absolute path: {configPath}\nSet databasePath to the absolute path of the real database file',
  'db.configTargetMissing': 'ShipQ database config points to a missing database: {databasePath}\nRestore that file, or set databasePath in {configPath} to the absolute path of the real database file\nShipQ will not silently create an empty replacement',
  'db.locationConflict': 'ShipQ found two databases and will not guess which one to use:\n- standard: {standardPath}\n- checkout: {checkoutPath}\nSet databasePath in {configPath} to the correct absolute path, then start ShipQ again',
  'db.checkoutMigrationTarget': 'ShipQ could not prepare the checkout database migration target: {checkoutPath}',

  'launchd.macosOnly': 'launchd status is only supported on macOS',
  'launchd.statusFailed': 'Could not read launchd status (exit code {code})',
  'launchd.noExitCode': 'none',

  'cli.help': `Usage:
  shipq apps discover [--root folder] | list
  shipq apps add --slug SLUG --platform ios|macos|android --repo-path PATH
    (--bundle-id ID | --package-name ID) [--release-type AFTER_APPROVAL|MANUAL] [--play-key-path PATH]
  shipq apps update ID [--auto-submit true|false] [--play-key-path PATH]
    (an empty --play-key-path clears the per-app Play key path)
  shipq webhook set HTTPS_URL | clear
  shipq apps pause | resume ID
  shipq queue add --app-id ID --version VERSION --build BUILD [--notes '{"en":"…"}']
    [--keep-queued] [--companion-tracks '{"wear:production":"1009"}']
    (default: older queued items for the same app are canceled and the new item goes first; --keep-queued appends)
  shipq queue set-companions ID '{"wear:production":"1009"}'
  shipq lock status | clear --confirm
  shipq queue resolve ID --as not-submitted|complete --confirm
  shipq queue check [itemId]
  shipq queue list
  shipq queue approve | unapprove | cancel ID
  shipq queue reorder ID POSITION
  shipq sync [--app-id ID]
  shipq tick [--dry-run | --live] [--periodic]
  shipq serve
  shipq launchd render [--dry-run | --live] | status
`,
  'cli.badArgs': 'Invalid command arguments. See shipq --help',
  'cli.positiveInt': '{label}: a positive integer is required',
  'cli.valueRequired': '{label} value is required',
  'cli.platformInvalid': '--platform must be one of ios, macos, android',
  'cli.identifierMismatch': 'Android uses --package-name; iOS and macOS use --bundle-id',
  'cli.jsonObject': '{flag} must be a JSON object with {hint}',
  'cli.notesHint': 'locales and text',
  'cli.companionsHint': 'tracks and versionCodes',
  'cli.renderExclusive': 'shipq launchd render takes exactly one of --dry-run or --live',
  'cli.launchdSubcommand': 'Specify one of shipq launchd render | status',
  'cli.discoverRootOnly': 'shipq apps discover only accepts --root',
  'cli.updateNeedsFlags': '--auto-submit or --play-key-path is required',
  'cli.unknownApps': 'Unknown apps command. See shipq --help',
  'cli.unknownQueue': 'Unknown queue command. See shipq --help',
  'cli.tickFlags': 'shipq tick takes one of --dry-run or --live, optionally with --periodic',
  'cli.unknownCommand': 'Unknown command. See shipq --help',
  'cli.failed': 'Command failed',
  'cli.appId': 'App ID',
  'cli.queueId': 'Queue ID',
  'cli.position': 'Position',

  'tray.open': 'Open Dashboard',
  'tray.syncNow': 'Sync Now',
  'tray.pauseAll': 'Pause all',
  'tray.quit': 'Quit ShipQ',
  'runtime.summary': 'In review {occupied} · Open slots {free} · Rejected {rejected} · Unchecked {unchecked} · {state}',
  'runtime.paused': 'Paused',
  'runtime.running': 'Running',

  'electron.loginItemFailed': 'ShipQ login item setup failed',
  'electron.externalLinkFailed': 'Failed to open external link',
  'electron.workerFailed': 'ShipQ worker run failed',
  'electron.startupFailed': 'ShipQ startup failed:',

  'guidance.playPermission': 'Grant this service account View app information and Release permissions for the app in Play Console',
  'guidance.sharedPlayAccount': 'Multiple apps share the same Play service account key. Split them into per-app accounts or the shared ShipQ account, and check View app information and Release permissions for each app in Play Console',
};

export type CatalogKey = keyof typeof ko;
export type Language = 'ko' | 'en';

let current: Language = 'ko';
let storedSetting = 'system';
let storedSystemLocale = '';

export function getLanguage(): Language {
  return current;
}

// 테스트에서 언어를 직접 고정할 때 쓴다
export function setLanguage(lang: string): void {
  current = lang === 'ko' ? 'ko' : 'en';
}

type ExecOut = (command: string, args: string[]) => string;

function defaultExec(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
}

// defaults read -g AppleLanguages는 ( "ko-KR", "en-KR" ) 형태, AppleLocale은 ko_KR 형태로 온다
function macSystemLocale(exec: ExecOut): string {
  try {
    const list = exec('/usr/bin/defaults', ['read', '-g', 'AppleLanguages']);
    const first = /"([^"]+)"/.exec(list) ?? /\(([^",\s)]+)/.exec(list);
    if (first?.[1]) return first[1];
  } catch { /* 아래 AppleLocale로 넘어간다 */ }
  try {
    const locale = exec('/usr/bin/defaults', ['read', '-g', 'AppleLocale']).trim().split(/\s/)[0];
    if (locale) return locale.replace('_', '-');
  } catch { /* 읽기 실패는 영어로 둔다 */ }
  return '';
}

// 환경의 로케일 값이 언어를 담지 않는 무효 값(C, C.UTF-8, POSIX)인지
function emptyLocale(value: string): boolean {
  const head = value.split('.')[0].split('@')[0];
  return head === 'C' || head === 'POSIX' || head === '';
}

let cachedMacLocale: string | undefined;

// LC_ALL/LC_MESSAGES/LANG 중 먼저 잡히는 값. launchd·GUI 실행처럼 비어 있거나 C/POSIX이고 macOS면 시스템 선호 언어를 읽는다
export function systemLocaleFromEnv(env: NodeJS.ProcessEnv = process.env, exec?: ExecOut): string {
  const raw = env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  if (!emptyLocale(raw)) return raw;
  if (process.platform !== 'darwin') return raw;
  if (exec) return macSystemLocale(exec);
  cachedMacLocale ??= macSystemLocale(defaultExec);
  return cachedMacLocale;
}

// SHIPQ_LANG이나 저장된 ko/en이 있으면 기기 언어는 쓰이지 않으므로 macOS 선호 언어도 읽지 않는다
export function resolveSystemLocale(setting: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  if (env.SHIPQ_LANG === 'ko' || env.SHIPQ_LANG === 'en') return '';
  if (setting === 'ko' || setting === 'en') return '';
  return systemLocaleFromEnv(env);
}

export function pickLanguage(setting: string | undefined, systemLocale: string | undefined): Language {
  if (setting === 'ko' || setting === 'en') return setting;
  return /^ko/i.test(String(systemLocale ?? '')) ? 'ko' : 'en';
}

function resolveCurrent(): Language {
  const override = process.env.SHIPQ_LANG;
  if (override === 'ko' || override === 'en') return override;
  return pickLanguage(storedSetting, storedSystemLocale);
}

// 프로세스 시작 시 한 번: 저장된 설정과 기기 언어를 심어 둔다
export function configureLanguage(setting: string | undefined, systemLocale: string): void {
  storedSetting = setting === 'ko' || setting === 'en' ? setting : 'system';
  storedSystemLocale = systemLocale ?? '';
  current = resolveCurrent();
}

// 설정 화면에서 language가 바뀌면 재시작 없이 다시 결정한다 (SHIPQ_LANG은 여전히 최우선)
export function applySettingsLanguage(setting: string | undefined): Language {
  storedSetting = setting === 'ko' || setting === 'en' ? setting : 'system';
  current = resolveCurrent();
  return current;
}

export function t(key: CatalogKey, params?: Record<string, string | number>): string {
  const value = (current === 'ko' ? ko : en)[key] ?? ko[key] ?? key;
  if (!params) return value;
  return value.replace(/\{(\w+)\}/g, (match, name) => String(params[name] ?? match));
}

// 테스트·키 대칭 점검용
export const catalogs = { ko, en };
