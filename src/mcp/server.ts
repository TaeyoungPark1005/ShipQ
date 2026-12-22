import { verifySetup, type Probes } from '../core/verify.js';
import { notificationPatch } from '../core/preferences.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { discoverApps, resolveDiscoveryRootEntries, DiscoveryRootNotFoundError, DiscoveryRootRequiredError, DiscoveryRootUnreadableError } from '../core/discover.js';
import { checkQueue, clearLock, lockStatus, resolveSubmission, tick, writeEnabled } from '../core/worker.js';
import { RepositoryError, type Repository } from '../db/repository.js';
import type { Adapter } from '../types.js';

const id = z.int().positive();
const scope = z.strictObject({ appId: id.optional() });
const empty = z.strictObject({});
const releaseType = z.enum(['AFTER_APPROVAL', 'MANUAL']);
const notes = z.record(z.string().regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/), z.string().min(1).max(4000));
const text = z.string().min(1).max(256);

function result(data: object, isError = false): CallToolResult {
  return { isError, structuredContent: { ...data }, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

export function createMcpServer(repo: Repository, options: { probes?: Probes; adapter?: Adapter; discoveryRoot?: string } = {}) {
  const server = new Server({ name: 'shipq', version: '0.1.0' }, { capabilities: { tools: {} } });
  const tools: Tool[] = [];
  const handlers = new Map<string, (args: unknown) => Promise<CallToolResult>>();

  function register<S extends z.ZodObject>(
    name: string, description: string, schema: S, run: (input: z.output<S>) => object | Promise<object>,
  ) {
    const inputSchema = z.toJSONSchema(schema, { io: 'input' }) as Tool['inputSchema'];
    tools.push({ name, description, inputSchema });
    handlers.set(name, async args => {
      const parsed = schema.safeParse(args);
      if (!parsed.success) return result({ code: 'invalid_arguments' }, true);
      return result(await run(parsed.data));
    });
  }

  register('shipq_notifications_get', 'Read notification preferences.', empty, () => repo.notificationSettings());
  register('shipq_notifications_set', 'Update notification preferences. Quiet hours use the system local timezone.', notificationPatch,
    patch => repo.setNotificationSettings(patch));
  register('shipq_queue_check', 'Check one or all queued builds without store writes. Play checks are partial.',
    z.strictObject({ itemId: id.optional() }), ({ itemId }) => checkQueue(repo, itemId, options.adapter));
  register('shipq_setup_verify', 'Test store read access once per minute.', empty, () => verifySetup(repo, options.probes));
  register('shipq_overview', 'Read apps, queue, counts and worker state.', empty, () => repo.overview());
  register('shipq_apps_list', 'List registered apps.', empty, () => ({ apps: repo.apps() }));
  register('shipq_apps_discover', 'Find local app candidates without registering them. Pass root as the user\'s projects parent folder when known; otherwise SHIPQ_PROJECTS_ROOT or already registered app locations are used.',
    z.strictObject({ root: z.string().min(1).max(4096).optional() }),
    async ({ root }) => {
      const roots = resolveDiscoveryRootEntries({ root: root ?? options.discoveryRoot, env: process.env, repoPaths: repo.apps().map(app => app.repoPath) });
      return { candidates: await discoverApps(roots) };
    });
  register('shipq_apps_add', 'Register an app with exactly one bundleId or Android packageName, optionally with an app-specific Play service account key path.', z.strictObject({
    slug: text, platform: z.enum(['ios', 'macos', 'android']), bundleId: text.optional(), packageName: text.optional(),
    repoPath: z.string().min(1).max(4096), releaseType: releaseType.default('AFTER_APPROVAL'),
    playKeyPath: z.string().max(4096).nullable().optional(),
  }).refine(input => (input.bundleId === undefined) !== (input.packageName === undefined)
    && (input.packageName === undefined || input.platform === 'android')), input => repo.addApp(input));
  register('shipq_apps_update', 'Toggle automatic submission of approved heads, pause/resume, change release policy or set an app-specific Play key path. A policy change clears queued approvals.',
    z.strictObject({ appId: id, autoSubmit: z.boolean().optional(), paused: z.boolean().optional(), releaseType: releaseType.optional(),
      playKeyPath: z.string().max(4096).nullable().optional() }),
    ({ appId, ...patch }) => repo.patchApp(appId, patch));
  register('shipq_webhook_set', 'Set an HTTPS notification webhook or clear it with null.',
    z.strictObject({ url: z.string().nullable() }), ({ url }) => repo.setWebhookUrl(url));
  register('shipq_sync', 'Refresh store state for one or all apps without submitting. Rejections can trigger notifications.',
    scope, ({ appId }) => tick(repo, { appId, syncOnly: true }, options.adapter));

  register('shipq_queue_list', 'List queue items, excluding complete and cancelled items by default.', scope.extend({
    includeCompleted: z.boolean().default(false), includeCancelled: z.boolean().default(false),
  }), ({ appId, includeCompleted, includeCancelled }) => ({
    queue: repo.queue().filter(item => (appId === undefined || item.appId === appId)
      && (includeCompleted || item.status !== 'complete') && (includeCancelled || item.status !== 'cancelled')),
  }));
  register('shipq_queue_add', 'Queue an ASC build resource ID or Play versionCode with localized notes. Approval allows future live submission. By default any previously queued items for the same app are superseded (cancelled) and the new item takes position 1; pass keepQueued to stack behind them instead. Android items may declare Play companion tracks (for example wear:production) with their versionCodes.',
    z.strictObject({ appId: id, version: text, build: text, notes: notes.default({}), approved: z.boolean().default(false),
      keepQueued: z.boolean().default(false), companionTracks: z.record(z.string(), z.string()).default({}) }),
    ({ approved, ...input }) => repo.addQueue(input, approved));
  register('shipq_queue_update', 'Edit a queued item. Position starts at 1. Only cancellation may change status.',
    z.strictObject({ itemId: id, approved: z.boolean().optional(), position: id.optional(), notes: notes.optional(),
      companionTracks: z.record(z.string(), z.string()).optional(),
      status: z.literal('cancelled').optional() }), ({ itemId, ...patch }) => repo.updateQueue(itemId, patch));
  register('shipq_queue_delete', 'Delete a queued or cancelled item locally.', z.strictObject({ itemId: id }),
    ({ itemId }) => repo.deleteQueue(itemId));

  register('shipq_tick_dry_run', 'Sync and preview the next submission for one or all apps. May notify on rejection.',
    scope, ({ appId }) => tick(repo, { appId, dryRun: true }, options.adapter));
  register('shipq_tick_live', 'May submit one approved build to the store. Requires explicit user authorization and store write approval.',
    z.strictObject({ appId: id, confirmLive: z.literal(true) }), ({ appId }) => {
      if (!writeEnabled(repo.app(appId))) throw new RepositoryError(409, 'write_approval_missing');
      return tick(repo, { appId, dryRun: false }, options.adapter);
    });
  register('shipq_global_pause', 'Pause or resume submissions globally.', z.strictObject({ paused: z.boolean() }),
    ({ paused }) => ({ paused: repo.setGlobalPause(paused) }));
  register('shipq_lock_status', 'Inspect worker lock and process liveness.', empty, () => lockStatus(repo));
  register('shipq_lock_clear', 'Clear a dead worker lock after explicit confirmation.',
    z.strictObject({ confirm: z.literal(true) }), () => clearLock(repo));
  register('shipq_queue_resolve', 'Recheck the store and resolve one active item after manual verification.',
    z.strictObject({ itemId: id, outcome: z.enum(['not_submitted', 'complete']), confirmManualCheck: z.literal(true) }),
    ({ itemId, outcome }) => resolveSubmission(repo, itemId, outcome, options.adapter));
  register('shipq_reviews_list', 'Read the latest 30 review cycles, app statistics and platform statistics.',
    z.strictObject({ appId: id }), ({ appId }) => repo.reviews(appId));
  register('shipq_events_list', 'Read recent audit events, newest first.', scope.extend({ limit: id.max(200).default(200) }),
    ({ appId, limit }) => ({ events: (appId ? repo.eventsByApp(appId) : repo.events()).slice(0, limit) }));

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const handler = handlers.get(params.name);
    if (!handler) return result({ code: 'unknown_tool' }, true);
    try {
      return await handler(params.arguments ?? {});
    } catch (error) {
      if (error instanceof DiscoveryRootRequiredError) return result({ code: 'discovery_root_required', message: error.message }, true);
      if (error instanceof DiscoveryRootNotFoundError) return result({ code: 'discovery_root_not_found', message: error.message }, true);
      if (error instanceof DiscoveryRootUnreadableError) return result({ code: 'discovery_root_unreadable', message: error.message }, true);
      const code = error instanceof RepositoryError && /^[a-z_]{1,64}$/.test(error.message)
        ? error.message : 'internal_error';
      return result({ code }, true);
    }
  });
  return server;
}
