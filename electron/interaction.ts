import type { BrowserWindow, BrowserWindowConstructorOptions, Point, Rectangle } from 'electron';
import type { App } from '../src/types.js';

export type TrayApp = Pick<App, 'slot'> & { sync?: Pick<App['sync'], 'stale' | 'error'> };

export const POPOVER_WIDTH = 420;
export const POPOVER_HEIGHT = 600;

export function needsSyncAttention({ sync }: TrayApp) {
  return sync?.stale || sync?.error === 'AUTH' || sync?.error === 'NOT_FOUND';
}

export function trayState(apps: TrayApp[], paused: boolean) {
  if (apps.some(app => app.slot === 'REJECTED')) return 'alert';
  if (apps.some(needsSyncAttention)) return 'stale';
  if (paused) return 'paused';
  return apps.some(app => app.slot === 'OCCUPIED') ? 'review' : 'idle';
}

export function position(tray: Rectangle, area: Rectangle) {
  const width = Math.min(POPOVER_WIDTH, area.width);
  const height = Math.min(POPOVER_HEIGHT, area.height);
  return {
    x: Math.max(area.x, Math.min(area.x + area.width - width, Math.round(tray.x + (tray.width - width) / 2))),
    y: Math.max(area.y, Math.min(area.y + area.height - height, tray.y + tray.height)),
    width, height,
  };
}

export function inside(p: Point, rect: Rectangle) {
  return p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height;
}

export function inPopoverArea(point: Point, tray: Rectangle, panel: Rectangle) {
  if (inside(point, tray) || inside(point, panel)) return true;
  // Connect the tray to the nearest horizontal point on the panel across the vertical gap.
  const left = Math.min(tray.x, Math.max(panel.x, tray.x + tray.width));
  const right = Math.max(tray.x + tray.width, Math.min(panel.x + panel.width, tray.x));
  const top = Math.min(tray.y + tray.height, panel.y + panel.height);
  const bottom = Math.max(tray.y, panel.y);
  return inside(point, { x: left, y: top, width: right - left, height: Math.max(0, bottom - top) });
}

export class Hover {
  mode: 'hidden' | 'waiting' | 'hover' | 'pinned' = 'hidden';
  private deadline?: number;
  private closedAt?: number;

  enter(now: number) {
    if (this.mode === 'hidden') {
      this.mode = 'waiting';
      this.deadline = now + 150;
    }
  }
  sample(now: number, inTray: boolean, inWindow: boolean) {
    if (this.mode === 'waiting') {
      if (!inTray) return this.close();
      if (now >= this.deadline!) {
        this.mode = 'hover';
        this.deadline = undefined;
      }
    } else if (this.mode === 'hover') {
      if (inTray || inWindow) this.deadline = undefined;
      else if (now >= (this.deadline ??= now + 250)) this.close();
    }
  }
  pin() {
    if (this.mode !== 'waiting' && this.mode !== 'hover') return;
    this.mode = 'pinned';
    this.deadline = undefined;
  }
  click(now = 0) {
    if (this.mode === 'pinned') return this.close();
    if (this.mode === 'hidden' && this.closedAt !== undefined && now - this.closedAt <= 200) return;
    this.mode = 'pinned';
    this.deadline = undefined;
    this.closedAt = undefined;
  }
  blur(now: number, inTray: boolean) {
    if (this.mode !== 'pinned' || inTray) return false;
    this.close();
    this.closedAt = now;
    return true;
  }
  close() {
    this.mode = 'hidden';
    this.deadline = undefined;
  }
}

export function popoverOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  return platform === 'darwin'
    ? { type: 'panel', fullscreenable: false, hiddenInMissionControl: true }
    : { fullscreenable: false };
}

export function configurePopover(window: Pick<BrowserWindow, 'setVisibleOnAllWorkspaces' | 'setAlwaysOnTop'>, platform: NodeJS.Platform) {
  if (platform === 'darwin') {
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.setAlwaysOnTop(true, 'pop-up-menu', 1);
  }
}

export function showPopover(window: Pick<BrowserWindow, 'showInactive' | 'show' | 'focus'>, platform: NodeJS.Platform, mode: Hover['mode']) {
  if (mode === 'pinned') { window.show(); window.focus(); }
  else window.showInactive();
}
