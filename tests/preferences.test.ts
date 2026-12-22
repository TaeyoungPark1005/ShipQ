import assert from 'node:assert/strict';
import test from 'node:test';
import { localClock, quietAt } from '../src/core/preferences.js';

test('quiet hours use the injected timezone across midnight', () => {
  const range = { start: '22:00', end: '08:00' };
  assert.equal(quietAt(range, Date.parse('2026-01-01T12:30:00Z'), 'America/New_York'), true);
  assert.equal(quietAt(range, Date.parse('2026-01-01T13:00:00Z'), 'America/New_York'), false);
  assert.equal(quietAt(range, Date.parse('2026-01-01T04:00:00Z'), 'America/New_York'), true);
  assert.equal(quietAt(range, Date.parse('2026-01-01T04:00:00Z'), 'Australia/Sydney'), false);
});

test('quiet hours follow daylight saving clock changes', () => {
  const range = { start: '02:30', end: '03:30' };
  assert.equal(quietAt(range, Date.parse('2026-03-08T06:45:00Z'), 'America/New_York'), false);
  assert.equal(quietAt(range, Date.parse('2026-03-08T07:15:00Z'), 'America/New_York'), true);
  assert.equal(localClock(Date.parse('2026-03-08T07:30:00Z'), 'America/New_York'), '03:30');
  assert.equal(quietAt(range, Date.parse('2026-11-01T05:45:00Z'), 'America/New_York'), false);
  assert.equal(quietAt(range, Date.parse('2026-11-01T07:30:00Z'), 'America/New_York'), true);
});
