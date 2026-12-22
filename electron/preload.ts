if (process.platform === 'darwin') {
  window.addEventListener('DOMContentLoaded', () => {
    document.documentElement.classList.add('electron-mac');
  }, { once: true });
}

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

contextBridge.exposeInMainWorld('shipqDesktop', {
  isElectron: true,
  openExternal: (url: string) => {
    if (typeof url === 'string') ipcRenderer.send('shipq:open-external', url);
  },
  openMain: (appId?: number) => {
    if (appId === undefined || (Number.isSafeInteger(appId) && appId > 0)) ipcRenderer.send('shipq:open-main', appId);
  },
  hidePopover: () => ipcRenderer.send('shipq:hide-popover'),
});
ipcRenderer.on('shipq:select-app', (_event, appId: number) => {
  window.dispatchEvent(new CustomEvent('shipq:select-app', { detail: { appId } }));
});
ipcRenderer.on('shipq:celebrate', (_event, payload: { appSlug?: string; version?: string | null; message?: string }) => {
  window.dispatchEvent(new CustomEvent('shipq:celebrate', { detail: payload ?? {} }));
});
ipcRenderer.on('shipq:popover-shown', () => {
  window.dispatchEvent(new CustomEvent('shipq:popover-shown'));
});
