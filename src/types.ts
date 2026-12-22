export type Platform = 'ios' | 'macos' | 'android';
export type Slot = 'FREE' | 'OCCUPIED' | 'REJECTED' | 'UNKNOWN';
export type ReleaseType = 'AFTER_APPROVAL' | 'MANUAL';

export interface DesktopSettings { openAtLogin: boolean; language: 'system' | 'ko' | 'en' }
export type Resolution = 'not_submitted' | 'complete';
export interface App {
  sync: { lastAt: string | null; lastOkAt: string | null; failCount: number; error: string | null; stale: boolean };
  next: { itemId: number | null; version: string | null; blockers: string[]; lastOutcome: string | null; lastOutcomeAt: string | null };
  id: number;
  slug: string;
  platform: Platform;
  bundleId: string; // Android packageName is normalized to bundleId
  repoPath: string;
  playKeyPath: string | null;
  releaseType: ReleaseType;
  paused: boolean;
  autoSubmit: boolean;
  ascAppId: string | null;
  inReviewSince: string | null;
  reviewElapsedHours: number | null;
  stalled: boolean;
  approvedAt: string | null;
  pendingReleaseHours: number | null;
  consoleUrl: string;
  slot: Slot;
  storeState: string | null;
  version: string | null;
  build: string | null;
}

export interface Preflight { status: 'ok' | 'failed' | 'partial'; code?: string }
export interface QueueItem {
  preflightStatus: Preflight['status'] | null;
  preflightCode: string | null;
  preflightAt: string | null;
  id: number;
  appId: number;
  version: string;
  build: string; // ASC build resource ID or Play versionCode
  notes: Record<string, string>;
  companionTracks: Record<string, string>;
  approved: boolean;
  position: number;
  status: string;
}

export interface Snapshot {
  error?: string;
  ascAppId?: string;
  inReviewSince?: string;
  slot: Slot;
  state: string;
  releaseType?: string;
  version?: string;
  build?: string;
  // ASC resource identity for reconciliation. null means display-only fallback.
  artifactId?: string | null;
  latestBuild?: string;
}

export type Warning = (code: string) => void;
export type CelebrationSound = 'none' | 'Glass' | 'Hero' | 'Funk' | 'Ping' | 'Purr';
export type CelebrationEffect = 'none' | 'window' | 'fullscreen';
export interface NotificationSettings {
  kinds: { rejected: boolean; stalled: boolean; autoSubmit: boolean; syncFailing: boolean; pendingRelease: boolean };
  stallHours: { apple: number; android: number };
  stallRepeatHours: number;
  pendingReleaseHours: number;
  quietHours: null | { start: string; end: string };
  reviewApprovedMac: boolean;
  celebrationSound: CelebrationSound;
  celebrationEffect: CelebrationEffect;
}
export type NotificationKind = 'approved' | 'rejected' | 'stalled' | 'info'
  | 'auto_submit_ok' | 'auto_submit_failed' | 'auto_submit_uncertain' | 'sync_failing' | 'submission_stuck' | 'pending_release';
export interface NotificationMeta {
  kind: NotificationKind;
  appSlug?: string;
  version?: string | null;
  sound?: CelebrationSound;
  effect?: CelebrationEffect;
}
export interface Adapter {
  deferIdleSync?(): boolean;
  preflight?(app: App, item: QueueItem, warn: Warning): Promise<Preflight>;
  syncApp(app: App, warn: Warning): Promise<Snapshot>;
  submitVersion(app: App, item: QueueItem, live: boolean, warn: Warning,
    guard: () => void): Promise<Snapshot>;
}
