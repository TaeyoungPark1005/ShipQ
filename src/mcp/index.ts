#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Repository } from '../db/repository.js';
import { createMcpServer } from './server.js';
import { configureLanguage, resolveSystemLocale } from '../i18n.js';

try {
  configureLanguage('system', resolveSystemLocale('system'));
  const repo = new Repository();
  configureLanguage(repo.desktopSettings().language, resolveSystemLocale(repo.desktopSettings().language));
  // stdin can reach EOF while a submission is still awaiting its provider.
  // Let Node drain outstanding I/O before closing the shared database.
  process.once('exit', () => repo.close());
  await createMcpServer(repo).connect(new StdioServerTransport());
} catch (error) {
  console.error(error instanceof Error && error.message ? error.message : 'ShipQ MCP startup failed');
  process.exitCode = 1;
}
