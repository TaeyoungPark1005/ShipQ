import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Never inherit operator approvals, credential locations or notification targets.
process.env.HOME = mkdtempSync(join(tmpdir(), 'shipq-test-home-'));
for (const name of Object.keys(process.env)) {
  if (/^(ASC_|PLAY_|GOOGLE_|SHIPQ_|GWS_|SLACK_|DISCORD_)/.test(name)) delete process.env[name];
}
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    throw new Error('External test request blocked');
  }
  return localFetch(input, { ...init, redirect: 'error' });
};
