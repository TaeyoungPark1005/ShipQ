export const migrations = [
  `
  CREATE TABLE apps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL CHECK (platform IN ('ios','macos','android')),
    bundleId TEXT NOT NULL,
    repoPath TEXT NOT NULL,
    releaseType TEXT NOT NULL CHECK (releaseType IN ('AFTER_APPROVAL','MANUAL')),
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
    slot TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (slot IN ('FREE','OCCUPIED','REJECTED','UNKNOWN')),
    rejectionLatched INTEGER NOT NULL DEFAULT 0 CHECK (rejectionLatched IN (0,1)),
    UNIQUE(platform, bundleId)
  ) STRICT;
  CREATE TABLE queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    appId INTEGER NOT NULL REFERENCES apps(id),
    version TEXT NOT NULL,
    build TEXT NOT NULL,
    notes TEXT NOT NULL,
    approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
    position INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
      ('queued','cancelled','submitting','submitted','uncertain','complete','rejected'))
  ) STRICT;
  CREATE UNIQUE INDEX unique_live_artifact ON queue(appId,build) WHERE status != 'cancelled';
  CREATE UNIQUE INDEX unique_active_submission ON queue(appId) WHERE status IN ('submitting','submitted','uncertain');
  CREATE INDEX fifo ON queue(appId,status,approved,position,id);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    kind TEXT NOT NULL,
    appId INTEGER REFERENCES apps(id),
    queueId INTEGER REFERENCES queue(id) ON DELETE SET NULL,
    detail TEXT NOT NULL
  ) STRICT;
  CREATE TABLE worker (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
    lastTickAt TEXT,
    mode TEXT,
    result TEXT
  ) STRICT;
  INSERT INTO worker(id) VALUES(1);
  `,
  `ALTER TABLE apps ADD COLUMN last_version TEXT;
   ALTER TABLE apps ADD COLUMN last_build TEXT;`,
  `ALTER TABLE apps ADD COLUMN auto_submit INTEGER NOT NULL DEFAULT 0 CHECK (auto_submit IN (0,1));
   ALTER TABLE apps ADD COLUMN in_review_since TEXT;
   ALTER TABLE apps ADD COLUMN asc_app_id TEXT;
   ALTER TABLE apps ADD COLUMN stall_notified_at TEXT;
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`,
  `ALTER TABLE apps ADD COLUMN last_store_state TEXT;`,
  `ALTER TABLE apps ADD COLUMN last_sync_at TEXT;
   ALTER TABLE apps ADD COLUMN last_sync_ok_at TEXT;
   ALTER TABLE apps ADD COLUMN sync_fail_count INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE apps ADD COLUMN last_sync_error TEXT;
   ALTER TABLE apps ADD COLUMN sync_alerted_at TEXT;
   ALTER TABLE apps ADD COLUMN last_outcome TEXT;
   ALTER TABLE apps ADD COLUMN last_outcome_at TEXT;
   CREATE INDEX events_app ON events(appId, id);
   INSERT INTO settings(key,value) VALUES('desktop_settings','{"openAtLogin":false}');`,
  // approved_at: 출시 대기 상태에 들어간 시각. preflight_code: 실패 사유 코드
  `ALTER TABLE apps ADD COLUMN approved_at TEXT;
   ALTER TABLE apps ADD COLUMN release_reminded_at TEXT;
   ALTER TABLE apps ADD COLUMN stall_notified_count INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE queue ADD COLUMN preflight_status TEXT
     CHECK (preflight_status IN ('ok','failed','partial') OR preflight_status IS NULL);
   ALTER TABLE queue ADD COLUMN preflight_code TEXT;
   ALTER TABLE queue ADD COLUMN preflight_at TEXT;`,
  // started_at: 심사 시작(스토어 시각 우선, 없으면 최초 관측 시각) / approved_at: 승인(출시 대기 진입 또는 바로 출시) / ended_at: 슬롯이 비거나 리젝된 시각
  `CREATE TABLE review_cycles (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     appId INTEGER NOT NULL REFERENCES apps(id),
     version TEXT, build TEXT,
     started_at TEXT NOT NULL,
     approved_at TEXT,
     ended_at TEXT,
     outcome TEXT CHECK (outcome IN ('approved','rejected','withdrawn','unknown') OR outcome IS NULL),
     started_source TEXT NOT NULL CHECK (started_source IN ('store','observed','backfill')),
     queueId INTEGER REFERENCES queue(id) ON DELETE SET NULL
   ) STRICT;
   CREATE UNIQUE INDEX one_open_cycle ON review_cycles(appId) WHERE ended_at IS NULL;
   CREATE INDEX cycles_app_recent ON review_cycles(appId, id DESC);`,
  `ALTER TABLE queue ADD COLUMN companion_tracks TEXT NOT NULL DEFAULT '{}';`,
  `ALTER TABLE apps ADD COLUMN play_key_path TEXT;`,
];
