import { verifySetup, type Probes } from '../core/verify.js';
import { applySettingsLanguage, configureLanguage, resolveSystemLocale, t } from '../i18n.js';
import { quietAt } from '../core/preferences.js';
import { inspectSetup } from '../core/setup.js';
import { appIcon } from '../core/icon.js';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { discoverApps, resolveDiscoveryRootEntries, DiscoveryRootNotFoundError, DiscoveryRootRequiredError, DiscoveryRootUnreadableError } from '../core/discover.js';
import { clearLock, lockStatus, resolveSubmission, tick, type TickOptions } from '../core/worker.js';
import { Repository, RepositoryError } from '../db/repository.js';
import type { Adapter, DesktopSettings, NotificationSettings } from '../types.js';

export const listenHost = '127.0.0.1';
export const listenPort = 4780;

const staticAssets = {
  '/popover.html': ['popover.html', 'text/html; charset=utf-8'],
  '/assets/popover.js': ['popover.js', 'text/javascript; charset=utf-8'],
  '/assets/popover.css': ['popover.css', 'text/css; charset=utf-8'],
  '/celebration.html': ['celebration.html', 'text/html; charset=utf-8'],
  '/assets/celebration.js': ['celebration.js', 'text/javascript; charset=utf-8'],
  '/assets/celebration.css': ['celebration.css', 'text/css; charset=utf-8'],
  '/assets/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/assets/timeline.js': ['timeline.js', 'text/javascript; charset=utf-8'],
  '/assets/ui.js': ['ui.js', 'text/javascript; charset=utf-8'],
  '/assets/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/assets/mcp-config.js': ['mcp-config.js', 'text/javascript; charset=utf-8'],
  '/assets/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/assets/brand-mark.svg': ['brand-mark.svg', 'image/svg+xml'],
};

const monitorRoutes = new Set([
  'GET /', ...Object.keys(staticAssets).map(path => 'GET ' + path),
  'GET /api/notifications', 'POST /api/setup/verify',
  'GET /api/setup', 'GET /api/overview', 'GET /api/apps', 'GET /api/queue', 'GET /api/events',
  'GET /api/settings/notifications', 'GET /api/settings/general', 'POST /api/settings/desktop',
  'POST /api/sync', 'POST /api/settings/global-pause',
  'POST /api/settings/notifications', 'POST /api/settings/notifications/test',
]);

class RequestError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

function json(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload ?? null));
}

function checkRequest(request: IncomingMessage): void {
  const headers = request.headersDistinct;
  const port = request.socket.localPort;
  const host = headers.host?.[0];
  if (headers.host?.length !== 1 || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
    throw new RequestError(403, t('http.hostMismatch'));
  }
  if (headers.origin && (headers.origin.length !== 1 || headers.origin[0] !== `http://${host}`)) {
    throw new RequestError(403, t('http.foreignOrigin'));
  }
  if (headers['sec-fetch-site']?.some(value => value !== 'same-origin' && value !== 'none')) {
    throw new RequestError(403, t('http.foreignOrigin'));
  }
  if (!request.url?.startsWith('/') || request.url.startsWith('//') || /[\\\\;?#]/.test(request.url)) {
    throw new RequestError(400, t('http.badPath'));
  }
}

async function body(request: IncomingMessage, optional = false): Promise<Record<string, unknown>> {
  const max = 32 * 1024;
  if (optional && !request.headers['transfer-encoding']
      && (!request.headers['content-length'] || request.headers['content-length'] === '0')
      && request.headers['content-type'] === undefined) return {};
  if (request.headersDistinct['content-type']?.length !== 1
      || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) {
    throw new RequestError(415, t('http.jsonRequired'));
  }
  if (Number(request.headers['content-length']) > max) throw new RequestError(413, t('http.tooLarge'));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as string);
    size += chunk.length;
    if (size > max) throw new RequestError(413, t('http.tooLarge'));
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, t('http.badJson'));
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RequestError(400, t('http.objectRequired'));
  }
  return value as Record<string, unknown>;
}

function only(input: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(input).some(key => !keys.includes(key))) {
    throw new RequestError(400, t('http.unsupportedField'));
  }
}

function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new RequestError(400, t('http.idPositive'));
  }
  return value;
}

export function createReviewServer(repo: Repository, options: {
  discoveryRoot?: string;
  adapter?: Adapter;
  probes?: Probes;
  desktopWorker?: (options: TickOptions) => ReturnType<typeof tick>;
  onDesktopSettings?: (settings: DesktopSettings) => void | Promise<void>;
  testNotify?: (settings: NotificationSettings) => Promise<void>;
  readOnlyMonitor?: boolean;
  /** Checkout that owns dist/mcp/index.js when the server itself runs from a checkout. */
  projectRoot?: string;
  /** Actual command contract for launching the MCP server in this runtime. */
  mcp?: { command: string; args: string[]; env: Record<string, string>; built?: boolean };
  /** Electron은 app.getLocale(), CLI는 LC_ALL/LANG을 넘긴다 */
  systemLocale?: string;
} = {}) {
  configureLanguage(repo.desktopSettings().language, options.systemLocale ?? resolveSystemLocale(repo.desktopSettings().language));
  const run = options.desktopWorker ?? ((input: TickOptions) => tick(repo, input, options.adapter));
  return createServer({ headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000 },
    (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('X-Frame-Options', 'DENY');
      response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; img-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'");
      void route(request, response).catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof RequestError || error instanceof RepositoryError) {
          if (error.status === 413) response.setHeader('Connection', 'close');
          json(response, error.status, { error: error.message });
        } else {
          console.error(t('http.consoleFailed'));
          json(response, 500, { error: t('http.processingFailed') });
        }
      });
    });

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url;
    const method = request.method;
    const icon = method === 'GET' && /^\/api\/apps\/([1-9]\d*)\/icon$/.exec(path ?? '');
    const events = method === 'GET' && /^\/api\/apps\/([1-9]\d*)\/events$/.exec(path ?? '');
    const reviews = method === 'GET' && /^\/api\/apps\/([1-9]\d*)\/reviews$/.exec(path ?? '');
    if (options.readOnlyMonitor && !events && !reviews && !icon && !monitorRoutes.has(method + ' ' + path)) {
      throw new RequestError(403, t('http.monitorUnsupported'));
    }
    checkRequest(request);
    if (reviews) return json(response, 200, repo.reviews(id(Number(reviews[1]))));
    if (events) return json(response, 200, repo.eventsByApp(id(Number(events[1]))));
    if (icon) {
      const id = Number(icon[1]);
      const bytes = Number.isSafeInteger(id) && await appIcon(repo.app(id));
      if (!bytes) throw new RequestError(404, 'icon_not_found');
      response.writeHead(200, { 'Content-Type': 'image/png', 'Cross-Origin-Resource-Policy': 'same-origin' });
      response.end(bytes);
      return;
    }
    if (method === 'GET') {
      switch (path) {
        case '/':
        case '/index.html': {
          const page = await readFile(new URL('../../public/index.html', import.meta.url));
          response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          response.end(page);
          return;
        }
        case '/popover.html':
        case '/assets/popover.js':
        case '/assets/popover.css':
        case '/celebration.html':
        case '/assets/celebration.js':
        case '/assets/celebration.css':
        case '/assets/app.js':
        case '/assets/timeline.js':
        case '/assets/i18n.js':
        case '/assets/mcp-config.js':
        case '/assets/ui.js':
        case '/assets/styles.css':
        case '/assets/brand-mark.svg': {
          const [file, type] = staticAssets[path];
          const asset = await readFile(new URL(`../../public/${file}`, import.meta.url));
          response.writeHead(200, { 'Content-Type': type });
          response.end(asset);
          return;
        }
        case '/api/lock': return json(response, 200, lockStatus(repo));
        case '/api/setup': return json(response, 200, await inspectSetup(repo.apps(), { projectRoot: options.projectRoot, mcp: options.mcp }));
        case '/api/overview': return json(response, 200, repo.overview());
        case '/api/apps': return json(response, 200, repo.apps());
        case '/api/queue': return json(response, 200, repo.queue());
        case '/api/notifications': return json(response, 200, repo.notifications());
        case '/api/events': return json(response, 200, repo.events());
        case '/api/settings/notifications': return json(response, 200, repo.notificationSettings());
        case '/api/settings/general': return json(response, 200, { language: repo.desktopSettings().language });
      }
    }
    if (method === 'POST') {
      const resolve = /^\/api\/queue\/([1-9]\d*)\/resolve$/.exec(path ?? '');
      if (resolve || path === '/api/lock/clear') {
        const input = await body(request);
        only(input, resolve ? ['confirm', 'outcome'] : ['confirm']);
        if (input.confirm !== true) throw new RequestError(400, 'confirmation_required');
        if (!resolve) return json(response, 200, clearLock(repo));
        if (input.outcome !== 'complete' && input.outcome !== 'not_submitted') throw new RequestError(400, 'invalid_outcome');
        return json(response, 200, await resolveSubmission(repo, id(Number(resolve[1])), input.outcome, options.adapter));
      }
      switch (path) {
        case '/api/setup/verify': {
          if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0) !== 0) {
            throw new RequestError(400, 'body_not_allowed');
          }
          return json(response, 200, await verifySetup(repo, options.probes));
        }
        case '/api/settings/desktop': {
          const settings = repo.setDesktopSettings(await body(request));
          applySettingsLanguage(settings.language);
          await options.onDesktopSettings?.(settings);
          return json(response, 200, settings);
        }
        case '/api/apps': {
          const input = await body(request);
          only(input, ['slug', 'platform', 'bundleId', 'packageName', 'repoPath', 'releaseType', 'playKeyPath']);
          if (Object.hasOwn(input, 'bundleId') && Object.hasOwn(input, 'packageName')) {
            throw new RequestError(400, t('http.oneIdentifier'));
          }
          return json(response, 201, repo.addApp(input));
        }
        case '/api/apps/discover': {
          const input = await body(request, true);
          only(input, ['root']);
          if (input.root !== undefined && (typeof input.root !== 'string' || !input.root.trim() || input.root.length > 4096)) {
            throw new RequestError(400, t('http.discoveryRootInvalid'));
          }
          try {
            const roots = resolveDiscoveryRootEntries({ root: input.root as string | undefined ?? options.discoveryRoot, env: process.env, repoPaths: repo.apps().map(app => app.repoPath) });
            return json(response, 200, await discoverApps(roots));
          } catch (error) {
            if (error instanceof DiscoveryRootRequiredError || error instanceof DiscoveryRootNotFoundError) throw new RequestError(400, error.message);
            if (error instanceof DiscoveryRootUnreadableError) throw new RequestError(403, error.message);
            throw error;
          }
        }
        case '/api/queue': {
          const input = await body(request);
          only(input, ['appId', 'version', 'build', 'notes', 'keepQueued', 'companionTracks']);
          return json(response, 201, repo.addQueue(input));
        }
        case '/api/sync': {
          const input = await body(request, true);
          only(input, ['appId']);
          const scope = Object.hasOwn(input, 'appId') ? { appId: id(input.appId) } : {};
          return json(response, 200, await run({ dryRun: true, syncOnly: true, ...scope }));
        }
        case '/api/tick': {
          const input = await body(request, true);
          only(input, ['dryRun', 'live']);
          const live = input.dryRun === false && input.live === true;
          const dryRun = (!Object.hasOwn(input, 'dryRun') || input.dryRun === true)
            && (!Object.hasOwn(input, 'live') || input.live === false);
          if (live && options.desktopWorker) throw new RequestError(403, t('http.desktopNoLive'));
          if (!live && !dryRun) {
            throw new RequestError(400, t('http.liveFlags'));
          }
          return json(response, 200, await run({ dryRun: !live }));
        }
        case '/api/settings/global-pause': {
          const input = await body(request);
          only(input, ['paused']);
          if (typeof input.paused !== 'boolean') throw new RequestError(400, t('http.pausedBoolean'));
          repo.setGlobalPause(input.paused);
          return json(response, 200, { paused: input.paused });
        }
        case '/api/settings/notifications': {
          const input = await body(request);
          return json(response, 200, repo.setNotificationSettings(input));
        }
        case '/api/settings/notifications/test': {
          only(await body(request, true), []);
          const settings = repo.notificationSettings();
          if (quietAt(settings.quietHours, repo.now())) repo.audit('notified', undefined, undefined, 'test');
          else if (options.testNotify) await options.testNotify(settings);
          return json(response, 200, { ok: true, settings });
        }
      }
    }
    const app = /^\/api\/apps\/(\d+)$/.exec(path ?? '');
    const item = /^\/api\/queue\/(\d+)$/.exec(path ?? '');
    if (method === 'PATCH' && app) return json(response, 200, repo.patchApp(id(Number(app[1])), await body(request)));
    if (method === 'PATCH' && item) return json(response, 200, repo.patchQueue(id(Number(item[1])), await body(request)));
    if (method === 'DELETE' && item) {
      only(await body(request, true), []);
      repo.deleteQueue(id(Number(item[1])));
      response.writeHead(204).end();
      return;
    }
    throw new RequestError(404, t('http.notFound'));
  }
}
