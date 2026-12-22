import { t, setLanguage, pickLanguage } from './i18n.js';

const COLORS = ['#22c55e', '#3b82f6', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316'];
const DURATION_MS = 2800;

export function runConfetti(canvas, duration = DURATION_MS) {
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.max(1, Math.floor(width * dpr));
  canvas.height = Math.max(1, Math.floor(height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (reduced) {
    ctx.clearRect(0, 0, width, height);
    return;
  }

  const count = Math.min(130, Math.max(70, Math.floor(width / 12)));
  const particles = Array.from({ length: count }, (_, index) => {
    const fromLeft = index % 2 === 0;
    const spread = (Math.random() - 0.5) * 1.1;
    const angle = (fromLeft ? -0.95 : -2.19) + spread * 0.45;
    const speed = 9 + Math.random() * 11;
    return {
      x: fromLeft ? width * (0.15 + Math.random() * 0.2) : width * (0.65 + Math.random() * 0.2),
      y: height * (0.18 + Math.random() * 0.14),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2,
      w: 6 + Math.random() * 6,
      h: 4 + Math.random() * 4,
      color: COLORS[index % COLORS.length],
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.26,
      gravity: 0.28 + Math.random() * 0.12,
      drag: 0.985,
    };
  });

  const start = performance.now();
  function frame(now) {
    const elapsed = now - start;
    ctx.clearRect(0, 0, width, height);
    if (elapsed >= duration) return;
    const fade = elapsed > duration - 700 ? Math.max(0, (duration - elapsed) / 700) : 1;
    ctx.globalAlpha = fade;
    for (const p of particles) {
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + p.gravity;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

const canvas = document.getElementById('confetti-canvas');
const pill = document.getElementById('celebrate-pill');
const title = document.getElementById('celebrate-title');

function show(payload = {}) {
  if (title && pill) {
    const label = typeof payload.message === 'string' && payload.message.trim()
      ? payload.message.trim()
      : t('celebrate.passed', { slug: payload.appSlug || t('celebrate.defaultSlug') });
    title.textContent = label;
    pill.hidden = false;
    requestAnimationFrame(() => pill.classList.add('is-visible'));
    setTimeout(() => pill.classList.remove('is-visible'), DURATION_MS - 350);
  }
  runConfetti(canvas, DURATION_MS);
}

if (canvas && pill) {
  // 축하 창도 저장된 언어 설정을 따른다. 메인 창에 import될 때는 언어를 건드리지 않는다
  void fetch('/api/settings/general').then(response => response.ok ? response.json() : null).then(settings => {
    setLanguage(pickLanguage(settings?.language ?? 'system', navigator.language));
  }).catch(() => setLanguage(pickLanguage('system', navigator.language)));
  window.addEventListener('shipq:celebrate', event => show(event.detail));
}
