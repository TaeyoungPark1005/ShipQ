import { Menu, Tray, nativeImage } from 'electron';
import type { Repository } from '../src/db/repository.js';
import { summary } from './runtime.js';

import { trayState } from './interaction.js';
import { t } from '../src/i18n.js';

// Alpha-only template, sampled at 4x per axis for crisp rounded edges.
function queueIcon(state: ReturnType<typeof trayState>) {
  const icon = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const width = 18 * scaleFactor;
    const pixels = Buffer.alloc(width * width * 4);
    for (let i = 0; i < width * width; i++) {
      let alpha = 0;
      for (let j = 0; j < 16; j++) {
        const x = (i % width + (j % 4 + 0.5) / 4) / scaleFactor;
        const y = (Math.floor(i / width) + (Math.floor(j / 4) + 0.5) / 4) / scaleFactor;
        const dot = Math.hypot(x - 14.8, y - 4);
        const dx = Math.abs(x - (state === 'idle' ? 9 : 7));
        const card = (cy: number, w: number, h: number, r: number) =>
          Math.hypot(Math.max(0, dx - w / 2 + r), Math.max(0, Math.abs(y - cy) - h / 2 + r)) <= r;
        if (state === 'stale' && x >= 11 && y <= 7.5) {
          const edge = y - 0.6 - 1.8 * Math.abs(x - 14.5);
          if (edge >= 0 && y <= 6.7 && (edge <= 2.1 || y >= 5.6)) alpha++;
        } else if (state !== 'idle' && dot < 3.9) {
          if (state === 'alert' && dot <= 3.1) alpha++;
          if (state === 'review' && dot <= 2.35) alpha++;
          if (state === 'paused' && dot <= 2.6 && dot >= 1.35) alpha += 0.65;
        } else {
          alpha += (state === 'paused' ? 0.6 : 1) * (card(12.1, 12, 6.2, 2.2) ? 1 :
            card(6.9, 8.8, 2.4, 1.2) ? 0.7 : card(3.8, 5.6, 2, 1) ? 0.42 : 0);
        }
      }
      pixels[i * 4 + 3] = Math.round(alpha * 255 / 16);
    }
    const buffer = nativeImage.createFromBitmap(pixels, { width, height: width }).toPNG();
    icon.addRepresentation({ scaleFactor, buffer });
  }
  icon.setTemplateImage(true);
  return icon;
}

export function createTray(repo: Repository, actions: {
  open(): void; sync(): void; quit(): void;
}) {
  const tray = new Tray(queueIcon('idle'));
  let menu: Menu;
  tray.on('right-click', () => tray.popUpContextMenu(menu));
  let previous = '';
  function refresh() {
    const paused = repo.isPaused();
    const apps = repo.apps();
    const label = summary(apps, paused);
    if (label === previous) return;
    previous = label;
    tray.setToolTip(`ShipQ · ${label}`);
    tray.setImage(queueIcon(trayState(apps, paused)));
    menu = Menu.buildFromTemplate([
      { label: t('tray.open'), click: actions.open },
      { label: t('tray.syncNow'), click: actions.sync },
      { label: t('tray.pauseAll'), type: 'checkbox', checked: paused, click: item => {
        repo.setGlobalPause(item.checked);
        refresh();
      } },
      { label: t('tray.quit'), click: actions.quit },
    ]);
  }
  refresh();
  const timer = setInterval(refresh, 5000);
  return { tray, refresh, destroy() { clearInterval(timer); tray.destroy(); } };
}
