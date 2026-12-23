import { app, BrowserWindow, dialog, Notification, ipcMain, net, powerMonitor, screen, shell } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Repository, databasePath } from '../src/db/repository.js';
import { createReviewServer } from '../src/server/index.js';
import type { TickOptions } from '../src/core/worker.js';
import type { CelebrationSound, DesktopSettings, NotificationMeta, NotificationSettings } from '../src/types.js';
import { createPopover } from './popover.js';
import { createTray } from './tray.js';
import { desktopWorker, externalLink, listen, scheduleSync } from './runtime.js';
import { configureLanguage, t } from '../src/i18n.js';

const SYSTEM_SOUNDS = new Set<CelebrationSound>(['Glass', 'Hero', 'Funk', 'Ping', 'Purr']);

let window: BrowserWindow | undefined;
let celebration: BrowserWindow | undefined;
let celebrationTimer: NodeJS.Timeout | undefined;
let quitting = false;
let cleanup: (() => Promise<void>) | undefined;

function playCelebrationSound(sound: CelebrationSound | undefined) {
  if (process.platform !== 'darwin' || !sound || sound === 'none' || !SYSTEM_SOUNDS.has(sound)) return;
  execFile('/usr/bin/afplay', [`/System/Library/Sounds/${sound}.aiff`], { timeout: 5000 }, () => {});
}

function closeCelebration() {
  if (celebrationTimer) { clearTimeout(celebrationTimer); celebrationTimer = undefined; }
  if (celebration && !celebration.isDestroyed()) celebration.close();
  celebration = undefined;
}

function openDashboard() {
  if (!window || quitting) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function start() {
  // 패키징본은 Info.plist의 icon.icns를 Dock·Finder에 쓴다. 개발 실행(electron .)만 같은 아이콘을 직접 단다
  if (!app.isPackaged) app.dock?.setIcon(resolve(import.meta.dirname, '../../build/icon.png'));
  configureLanguage('system', app.getLocale());
  const checkoutRoot = app.isPackaged ? null : resolve(import.meta.dirname, '../..');
  const repo = new Repository(databasePath({ checkoutRoot }));
  const mcpScript = fileURLToPath(new URL('../src/mcp/index.js', import.meta.url));
  const mcpEnv: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' };
  // electron:dev runs the same compiled tree as the packaged app, but the checkout adoption rules still apply there.
  if (!app.isPackaged) mcpEnv.SHIPQ_DB = repo.path;
  let dashboardUrl = '';
  function triggerCelebration(effect: NotificationMeta['effect'], payload: { appSlug?: string; version?: string | null; message: string }) {
    if (!effect || effect === 'none' || quitting) return;
    if (effect === 'window') {
      if (window && !window.isDestroyed() && window.isVisible()) {
        window.webContents.send('shipq:celebrate', payload);
      }
      return;
    }
    if (effect === 'fullscreen' && dashboardUrl) {
      closeCelebration();
      const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const overlay = celebration = new BrowserWindow({
        x, y, width, height,
        frame: false, transparent: true, resizable: false, movable: false,
        focusable: false, hasShadow: false, skipTaskbar: true, show: false,
        alwaysOnTop: true,
        webPreferences: {
          contextIsolation: true, nodeIntegration: false, sandbox: true,
          preload: resolve(import.meta.dirname, 'preload.cjs'),
        },
      });
      overlay.setIgnoreMouseEvents(true);
      overlay.setAlwaysOnTop(true, 'screen-saver');
      if (process.platform === 'darwin') overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      overlay.on('closed', () => { if (celebration === overlay) celebration = undefined; });
      overlay.webContents.once('did-finish-load', () => {
        if (overlay.isDestroyed() || quitting) return;
        overlay.showInactive();
        overlay.webContents.send('shipq:celebrate', payload);
        celebrationTimer = setTimeout(closeCelebration, 3200);
      });
      void overlay.loadURL(new URL('/celebration.html', dashboardUrl).href).catch(closeCelebration);
    }
  }
  const notify: TickOptions['notify'] = async (item, warn, message, meta) => {
    const approved = meta?.kind === 'approved';
    if (approved) {
      playCelebrationSound(meta.sound);
      triggerCelebration(meta.effect, { appSlug: meta.appSlug, version: meta.version, message });
    }
    if (!Notification.isSupported()) return warn('macos_notification_failed');
    const notification = new Notification({
      title: 'ShipQ', body: message,
      ...(approved ? { silent: true } : {}),
    });
    notification.on('click', () => {
      openDashboard();
      if (item.id > 0 && !quitting) window?.webContents.send('shipq:select-app', item.id);
    });
    notification.show();
  };
  const testNotify = async (settings: NotificationSettings) => {
    if (!settings.reviewApprovedMac) return;
    const message = t('notify.test');
    await notify({
      id: 0, slug: 'sample-app', platform: 'ios', bundleId: 'com.example.app', repoPath: '',
      releaseType: 'AFTER_APPROVAL', paused: false, autoSubmit: false, ascAppId: null, playKeyPath: null,
      inReviewSince: null, reviewElapsedHours: null, stalled: false, consoleUrl: '',
      slot: 'FREE', storeState: null, version: '1.0.0', build: '1',
    }, () => {}, message, {
      kind: 'approved', appSlug: 'ShipQ', version: null,
      sound: settings.celebrationSound, effect: settings.celebrationEffect,
    });
  };
  const login = app.getLoginItemSettings();
  const desktop = repo.desktopSettings();
  const onDesktopSettings = (settings: DesktopSettings) => {
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin });
    tray?.refresh();
  };
  if (desktop.openAtLogin !== login.openAtLogin) {
    try { onDesktopSettings(desktop); }
    catch { console.warn(t('electron.loginItemFailed')); }
  }
  const worker = desktopWorker(repo, notify);
  const server = createReviewServer(repo, { readOnlyMonitor: true, desktopWorker: worker.run, testNotify, onDesktopSettings,
    mcp: { command: process.execPath, args: [mcpScript], env: mcpEnv, built: existsSync(mcpScript) },
    systemLocale: app.getLocale() });
  let tray: ReturnType<typeof createTray> | undefined;
  let popover: ReturnType<typeof createPopover> | undefined;
  let schedule: ReturnType<typeof scheduleSync> | undefined;

  cleanup = async () => {
    if (schedule) {
      powerMonitor.off('suspend', schedule.suspend);
      powerMonitor.off('resume', schedule.resume);
      schedule.suspend();
    }
    closeCelebration();
    popover?.destroy();
    tray?.destroy();
    await new Promise<void>(done => server.close(() => done()));
    await worker.drain();
    repo.close();
  };
  const dashboard = dashboardUrl = await listen(server);
  if (quitting) return;
  const win = window = new BrowserWindow({
    width: 1240, height: 840, minWidth: 900, minHeight: 620,
    title: 'ShipQ', titleBarStyle: 'hiddenInset', show: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      preload: resolve(import.meta.dirname, 'preload.cjs'),
    },
  });
  win.on('close', event => {
    if (!quitting) { event.preventDefault(); win.hide(); }
  });
  function external(url: string) {
    const link = externalLink(url);
    if (link) void shell.openExternal(link).catch(() => console.error(t('electron.externalLinkFailed')));
  }
  ipcMain.on('shipq:open-external', (event, url: unknown) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || typeof url !== 'string') return;
    if ((event.sender === win.webContents && frame.url === dashboard) ||
        (event.sender === popover?.contents && frame.url === new URL('/popover.html', dashboard).href)) external(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== dashboard) { event.preventDefault(); external(url); }
  });
  win.webContents.on('will-redirect', event => event.preventDefault());
  function sync(periodic = false) {
    if (quitting) return;
    void (periodic ? worker.periodic() : worker.run())
      .then(result => {
        if (result.status !== 'ok') console.warn('ShipQ worker:', result.status);
      })
      .catch(() => console.error(t('electron.workerFailed')))
      .finally(() => {
        if (!quitting) tray?.refresh();
      });
  }
  tray = createTray(repo, { open: openDashboard, sync: () => sync(), quit: () => app.quit() });
  schedule = scheduleSync(() => sync(true), () => net.isOnline());
  powerMonitor.on('suspend', schedule.suspend);
  powerMonitor.on('resume', schedule.resume);
  await win.loadURL(dashboard);
  if (quitting) return;
  popover = createPopover(tray.tray, dashboard, win, openDashboard);
  await popover.load();
  if (!login.wasOpenedAtLogin) openDashboard();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', openDashboard);
  app.on('activate', openDashboard);
  app.on('before-quit', event => {
    if (!cleanup) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void cleanup().then(() => { cleanup = undefined; app.quit(); }, () => app.exit(1));
  });
  void app.whenReady().then(start).catch((error: Error) => {
    console.error(t('electron.startupFailed'), error.name);
    const message = error instanceof Error && error.message ? error.message : String(error);
    try { dialog.showErrorBox('ShipQ', message); } catch { /* The dialog must never hide the original startup failure. */ }
    process.exitCode = 1;
    app.quit();
  });
}
