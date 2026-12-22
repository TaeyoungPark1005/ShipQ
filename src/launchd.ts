import { t } from './i18n.js';
import { databasePath } from './db/repository.js';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const launchdLabel = 'com.jocoding.shipq';

function xml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

export function renderLaunchd(live = false): string {
  const workingDirectory = fileURLToPath(new URL('../', import.meta.url));
  const db = resolve(databasePath());
  const argumentsXml = [process.execPath, fileURLToPath(new URL('./cli.js', import.meta.url)), 'tick', live ? '--live' : '--dry-run', '--periodic']
    .map(value => '    <string>' + xml(value) + '</string>').join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${launchdLabel}</string>
  <key>ProgramArguments</key>
  <array>
${argumentsXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(workingDirectory)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>SHIPQ_DB</key><string>${xml(db)}</string></dict>
  <key>StartInterval</key>
  <integer>300</integer>
</dict>
</plist>
`;
}

export function launchdStatus(): { state: 'running' | 'loaded' | 'not-loaded'; label: string } {
  if (process.platform !== 'darwin' || !process.getuid) throw new Error(t('launchd.macosOnly'));
  const result = spawnSync('/bin/launchctl', ['print', `gui/${process.getuid()}/${launchdLabel}`], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (result.error) throw result.error;
  if (result.status === 0) {
    return { label: launchdLabel, state: /^\s*state\s*=\s*running\s*$/m.test(result.stdout) ? 'running' : 'loaded' };
  }
  if (result.stderr.includes('Could not find service')) return { label: launchdLabel, state: 'not-loaded' };
  throw new Error(t('launchd.statusFailed', { code: result.status ?? t('launchd.noExitCode') }));
}
