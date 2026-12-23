// MCP 설정 생성만 담당하는 순수 함수. DOM이 없으므로 Node 테스트에서 그대로 검증한다
const shellSafe = /^[A-Za-z0-9_@%+=:,./-]+$/;
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

export function shellPath(path) {
  const value = String(path);
  if (value.startsWith('~/')) {
    const rest = value.slice(2);
    return shellSafe.test(rest) ? value : '~/' + shellQuote(rest);
  }
  return shellSafe.test(value) ? value : shellQuote(value);
}

function shellEnvValue(value) {
  const text = String(value);
  return shellSafe.test(text) ? text : shellQuote(text);
}

function tomlString(value) {
  return JSON.stringify(value);
}

function tomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

export function mcpConfigValue(runtime) {
  const value = { command: runtime.command, args: runtime.args };
  if (Object.keys(runtime.env).length) value.env = runtime.env;
  return value;
}

export function mcpJson(runtime) {
  return JSON.stringify({ mcpServers: { shipq: mcpConfigValue(runtime) } }, null, 2)
    .replace(/\[\s+("[^"]+")\s+\]/, '[$1]');
}

export function mcpToml(runtime) {
  let output = `[mcp_servers.shipq]\ncommand = ${tomlString(runtime.command)}\nargs = [${runtime.args.map(tomlString).join(', ')}]`;
  const entries = Object.entries(runtime.env);
  if (entries.length) {
    output += '\n\n[mcp_servers.shipq.env]\n' + entries.map(([key, value]) => `${tomlKey(key)} = ${tomlString(String(value))}`).join('\n');
  }
  return output;
}

export function mcpShellCommand(runtime, display = {}) {
  const command = display.command || runtime.command;
  const args = runtime.args.map((value, index) => index === 0 && display.path ? display.path : value);
  const env = Object.entries(runtime.env ?? {}).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`invalid shell environment key: ${key}`);
    return `${key}=${shellEnvValue(value)}`;
  });
  return [...env, ...[command, ...args].map(shellPath)].join(' ');
}
