import { z } from 'zod';
import type { NotificationSettings, Slot } from '../types.js';

export const defaults: NotificationSettings = {
  reviewApprovedMac: true, celebrationSound: 'Glass', celebrationEffect: 'fullscreen',
  kinds: { rejected: true, stalled: true, autoSubmit: true, syncFailing: true, pendingRelease: true },
  stallHours: { apple: 48, android: 72 }, stallRepeatHours: 0, pendingReleaseHours: 24, quietHours: null,
};

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const interval = z.int().min(0).max(168).refine(n => !n || n >= 6);
const hours = z.int().min(6).max(240).optional();
const flag = z.boolean().optional();
export const notificationPatch = z.strictObject({
  reviewApprovedMac: flag,
  celebrationSound: z.enum(['none', 'Glass', 'Hero', 'Funk', 'Ping', 'Purr']).optional(),
  celebrationEffect: z.enum(['none', 'window', 'fullscreen']).optional(),
  kinds: z.strictObject({ rejected: flag, stalled: flag, autoSubmit: flag, syncFailing: flag, pendingRelease: flag }).optional(),
  stallHours: z.strictObject({ apple: hours, android: hours }).optional(),
  stallRepeatHours: interval.optional(), pendingReleaseHours: interval.optional(),
  quietHours: z.strictObject({ start: time, end: time }).nullable().optional(),
});

export function mergePreferences(base: NotificationSettings, patch: z.output<typeof notificationPatch>): NotificationSettings {
  return { ...base, ...patch, kinds: { ...base.kinds, ...patch.kinds }, stallHours: { ...base.stallHours, ...patch.stallHours } };
}

export function parseNotificationSettings(raw?: string) {
  let prefs = structuredClone(defaults);
  if (raw) {
    try {
      // Salvage valid fields independently, even in older or partially corrupt settings.
      for (const [key, value] of Object.entries(JSON.parse(raw))) {
        const parsed = notificationPatch.safeParse({ [key]: value });
        if (parsed.success) prefs = mergePreferences(prefs, parsed.data);
      }
    } catch { /* malformed JSON uses defaults */ }
  }
  return prefs;
}

export function localClock(now: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const value = (type: string) => parts.find(part => part.type === type)?.value ?? '00';
  return `${String(Number(value('hour')) % 24).padStart(2, '0')}:${value('minute')}`;
}

export function quietAt(range: NotificationSettings['quietHours'], now: number, timeZone?: string) {
  if (!range) return false;
  const clock = localClock(now, timeZone);
  const { start, end } = range;
  return start > end ? clock >= start || clock < end : clock >= start && clock < end;
}

export function syncInterval(slot: Slot, auto: boolean, queued: boolean) {
  return slot === 'FREE' && !auto && !queued ? 1_800_000 : 300_000;
}
