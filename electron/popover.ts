import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type Tray } from 'electron';
import { resolve } from 'node:path';
import { Hover, inside as insideTray, inPopoverArea, position, popoverOptions, configurePopover, showPopover, POPOVER_WIDTH, POPOVER_HEIGHT } from './interaction.js';

export function createPopover(tray: Tray, dashboard: string, main: BrowserWindow, openMain: () => void) {
  const url = new URL('/popover.html', dashboard).href;
  const pop = new BrowserWindow({
    width: POPOVER_WIDTH, height: POPOVER_HEIGHT, title: 'ShipQ', frame: false, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: true,
    roundedCorners: true, backgroundColor: '#191a1e', minimizable: false,
    ...popoverOptions(process.platform),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: resolve(import.meta.dirname, 'preload.cjs') },
  });
  configurePopover(pop, process.platform);
  pop.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  pop.webContents.on('will-navigate', event => event.preventDefault());
  pop.webContents.on('will-redirect', event => event.preventDefault());

  const state = new Hover();
  let timer: NodeJS.Timeout | undefined;
  function hide() {
    state.close();
    clearInterval(timer);
    timer = undefined;
    pop.hide();
  }
  function show() {
    const bounds = tray.getBounds();
    pop.setBounds(position(bounds, screen.getDisplayMatching(bounds).workArea));
    showPopover(pop, process.platform, state.mode);
    if (!pop.isDestroyed()) pop.webContents.send('shipq:popover-shown');
  }
  function watch() {
    if (timer) return;
    timer = setInterval(() => {
      const cursor = screen.getCursorScreenPoint();
      const bounds = tray.getBounds();
      const before = state.mode;
      state.sample(performance.now(), insideTray(cursor, bounds), inPopoverArea(cursor, bounds, pop.getBounds()));
      if (state.mode === 'hidden') hide();
      else if (before === 'waiting' && state.mode === 'hover') show();
    }, 50);
  }
  function enter() {
    state.enter(performance.now());
    if (state.mode === 'waiting') watch();
  }
  function click() {
    state.click(performance.now());
    if (state.mode === 'hidden') hide();
    else if (state.mode === 'pinned') {
      clearInterval(timer);
      timer = undefined;
      show();
    }
  }
  pop.on('focus', () => {
    if (state.mode !== 'waiting' && state.mode !== 'hover') return;
    state.pin();
    clearInterval(timer);
    timer = undefined;
  });
  pop.on('blur', () => {
    if (state.mode !== 'pinned') return;
    const inTray = insideTray(screen.getCursorScreenPoint(), tray.getBounds());
    if (state.blur(performance.now(), inTray)) hide();
  });
  pop.on('close', event => { event.preventDefault(); hide(); });
  pop.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); hide(); }
  });
  function trusted(event: IpcMainEvent) {
    return event.sender === pop.webContents && event.senderFrame === pop.webContents.mainFrame &&
      event.senderFrame.url === url;
  }
  function open(event: IpcMainEvent, id?: unknown) {
    if (!trusted(event) || (id !== undefined && (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1))) return;
    hide();
    openMain();
    if (id !== undefined) main.webContents.send('shipq:select-app', id);
  }
  function dismiss(event: IpcMainEvent) { if (trusted(event)) hide(); }
  ipcMain.on('shipq:open-main', open);
  ipcMain.on('shipq:hide-popover', dismiss);
  tray.on('mouse-enter', enter);
  tray.on('click', click);
  tray.prependListener('right-click', hide);
  return {
    contents: pop.webContents,
    load: () => pop.loadURL(url),
    destroy() {
      clearInterval(timer);
      tray.off('mouse-enter', enter);
      tray.off('click', click);
      tray.off('right-click', hide);
      ipcMain.off('shipq:open-main', open);
      ipcMain.off('shipq:hide-popover', dismiss);
      pop.destroy();
    },
  };
}
