import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mcpJson, mcpShellCommand, mcpToml, shellPath } from '../public/mcp-config.js';

test('MCP JSON and Codex TOML use the supplied command, args and env with correct escaping', () => {
  const runtime = {
    command: '/Applications/ShipQ App\'s/ShipQ',
    args: ['/Applications/ShipQ App\'s/Resources/app.asar/dist-electron/src/mcp/index.js'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
  const json = JSON.parse(mcpJson(runtime));
  assert.deepEqual(json.mcpServers.shipq, runtime);
  const toml = mcpToml(runtime);
  assert.match(toml, /^command = "\/Applications\/ShipQ App's\/ShipQ"$/m);
  assert.match(toml, /ELECTRON_RUN_AS_NODE = "1"/);
  assert.ok(toml.includes('[mcp_servers.shipq.env]'));
  assert.ok(!toml.includes('ShipQ App\\\'s'));
});

test('repository MCP configuration keeps the existing node command shape without env', () => {
  const runtime = { command: 'node', args: ['/tmp/shipq/dist/mcp/index.js'], env: {} };
  assert.deepEqual(JSON.parse(mcpJson(runtime)).mcpServers.shipq, { command: 'node', args: runtime.args });
  assert.equal(mcpToml(runtime), '[mcp_servers.shipq]\ncommand = "node"\nargs = ["/tmp/shipq/dist/mcp/index.js"]');
  assert.equal(mcpShellCommand(runtime), 'node /tmp/shipq/dist/mcp/index.js');
});

test('shell display quotes spaces, quotes, dollar signs and home shorthand correctly', () => {
  assert.equal(shellPath('/plain/path'), '/plain/path');
  assert.equal(shellPath('/tmp/ShipQ App'), "'/tmp/ShipQ App'");
  assert.equal(shellPath("/tmp/it's $HOME`x`"), '\'/tmp/it\'\\\'\'s $HOME`x`\'');
  assert.equal(shellPath('~/plain/path'), '~/plain/path');
  assert.equal(shellPath('~/ShipQ (1)/ShipQ'), `~/'ShipQ (1)/ShipQ'`);
  const runtime = {
    command: '/Applications/ShipQ App/ShipQ',
    args: ["/Applications/ShipQ App/Resources/app's.asar/dist-electron/src/mcp/index.js"],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
  const command = mcpShellCommand(runtime);
  assert.equal(command, 'ELECTRON_RUN_AS_NODE=1 \'/Applications/ShipQ App/ShipQ\' \'/Applications/ShipQ App/Resources/app\'\\\'\'s.asar/dist-electron/src/mcp/index.js\'');
});

test('shell command quotes shell punctuation and preserves environment through /bin/sh', t => {
  const root = mkdtempSync(join(tmpdir(), 'shipq-shell-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, `ShipQ (1) &;*?#|<>'s`);
  mkdirSync(folder, { recursive: true });
  const executable = join(folder, 'ShipQ');
  const scriptPath = join(folder, `mcp entry (1) &;*?#|<>.js`);
  writeFileSync(executable, '#!/bin/sh\nprintf \'env=%s\\n\' "$ELECTRON_RUN_AS_NODE"\nprintf \'argc=%s\\n\' "$#"\nprintf \'arg1=%s\\n\' "$1"\n');
  chmodSync(executable, 0o755);
  const command = mcpShellCommand({ command: executable, args: [scriptPath], env: { ELECTRON_RUN_AS_NODE: '1' } });
  const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
  assert.equal(output, `env=1\nargc=1\narg1=${scriptPath}\n`);
});

test('shell command quotes environment values and rejects names the shell cannot assign', () => {
  const runtime = { command: 'node', args: ['/tmp/x.js'], env: { TEST_VALUE: 'a value&(b)' } };
  assert.equal(mcpShellCommand(runtime), `TEST_VALUE='a value&(b)' node /tmp/x.js`);
  assert.throws(() => mcpShellCommand({ command: 'node', args: ['/tmp/x.js'], env: { 'BAD-NAME': '1' } }), /invalid shell environment key/);
});
