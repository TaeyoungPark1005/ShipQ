# ShipQ

[한국어 문서](README.ko.md)

ShipQ is a local review-queue manager for iOS, macOS, and Android apps. It watches the review slot of each registered app, queues already-uploaded builds, and can submit the next approved build when a slot becomes free. ShipQ does **not** upload binaries, create store accounts or app records, sign in to store consoles, or install a background daemon. It is an independent tool and is not affiliated with, endorsed by, or partnered with Apple or Google.

<img src=".github/assets/dashboard-en.png" alt="ShipQ dashboard: review status, submission queue, and review history for each app" width="1240">

The menu-bar popover shows every app's store review state at a glance:

<img src=".github/assets/popover-en.png" alt="ShipQ menu-bar popover listing each app's review state with summary counts" width="420">

*Shown with demo data.*

The dashboard, CLI, and MCP interface support Korean and English. Set `SHIPQ_LANG` to `ko` or `en`, or choose the language in the app settings.

## Download and install the desktop app

The intended download location is <https://github.com/TaeyoungPark1005/ShipQ/releases>. If no release assets are visible yet, use the source build below. When assets are present, choose the DMG matching your Mac: `arm64` for Apple silicon or `x64` for Intel. Open the DMG and move `ShipQ.app` to `Applications` before launching it.

The app is ad-hoc signed and is not notarized by Apple. If macOS blocks the first launch, follow Apple's official instructions in [Open an app by overriding security settings](https://support.apple.com/guide/mac-help/open-an-app-by-overriding-security-settings-mh40617/mac): try to open ShipQ, then open **System Settings** > **Privacy & Security**, choose **Open Anyway**, and confirm. Do not run the app from the DMG volume.

The downloaded app contains its own Node-compatible runtime and MCP server. Node.js is not required for the desktop app. The app does not include a database or store credentials.

When using only the downloaded app, these boundaries apply:

- The dashboard and menu bar are for monitoring, settings, and notifications. Registering apps, adding or approving queue items, and changing `autoSubmit` are done through the connected agent's MCP tools, not in the app UI.
- Live review submission is blocked by default. `shipq_tick_live` passes the write-approval check only in an MCP process whose configuration `env` explicitly contains `ASC_WRITE_APPROVED` set to `"1"` (iOS/macOS) or `PLAY_WRITE_APPROVED` set to `"1"` (Android). The dashboard does not generate this value. Advance approval of the queue item and `confirmLive: true` are still required.
- A Finder-launched app's periodic automatic submission does not receive those environment variables, so it cannot proceed to a live submission. Automatic submission currently requires the source-installed CLI and launchd path, and that process environment must also contain the same write-approval variable.

## Build and run from source

Use this path for development or for the CLI and MCP server outside the desktop app.

### 1. Clone, install, and build

```sh
git clone https://github.com/TaeyoungPark1005/ShipQ.git
cd ShipQ
npm ci
npm run build
npm test
alias shipq="$PWD/dist/cli.js"
```

Run the local dashboard with `npm start` (or `npm run dev` during development). It listens on <http://127.0.0.1:4780>. The server assumes a trusted local user. Do not expose it to a network, tunnel, or remote machine.

### 2. Prepare store keys

This applies to both the desktop app and a source checkout.

| Apps you manage | Credentials you need |
| --- | --- |
| iOS and/or macOS only | App Store Connect API team key |
| Android only | Google Play service account JSON key |
| Both | Both credentials |

You create and authorize each credential in your own Apple or Google account. ShipQ reads key files locally and uses private-key material only to sign JWTs on your Mac. The signed Apple JWT is sent to Apple's App Store Connect API. For Google Play, a signed JWT assertion is sent to Google's OAuth token endpoint, and the resulting access token is sent to the Google Play Developer API. ShipQ does not send key material to its developer or to a separate ShipQ server. Optional Slack or Discord notifications use fixed status messages and do not include credential material.

The dashboard's first-step guide includes copyable setup prompts. You can paste one into an AI agent and ask it to guide you through the same credential setup without printing key material.

<details>
<summary>Google Play service account: step-by-step</summary>

Official references: [Google Play Developer API getting started](https://developers.google.com/android-publisher/getting_started), [create service accounts](https://docs.cloud.google.com/iam/docs/service-accounts-create), [create and delete service account keys](https://docs.cloud.google.com/iam/docs/keys-create-delete), and [Play Console permissions](https://support.google.com/googleplay/android-developer/answer/9844686?hl=en).

1. In [Google Cloud Console](https://console.cloud.google.com/), create a new project or select an existing project.
2. Open the [Google Play Developer API page](https://console.developers.google.com/apis/api/androidpublisher.googleapis.com/) in that project and click **Enable**. The current Google documentation calls this API "Google Play Developer API"; its API service name is `androidpublisher.googleapis.com`.
3. Go to **IAM & Admin** > **Service Accounts** and click **Create service account**. The person creating it needs the `roles/iam.serviceAccountCreator` role or an equivalent permission. When the console offers optional project access for the new service account, skip it for ShipQ: Google's Play setup flow grants app access in Play Console, and does not list a Google Cloud project IAM role as required for this use. Do not grant Editor or Owner for ShipQ.
4. Open the service account, go to **Keys**, choose **Add key** > **Create new key**, select **JSON**, and download the file. Creating or deleting keys requires the `roles/iam.serviceAccountKeyAdmin` role or an equivalent permission.
5. Move the downloaded file into place and restrict it. Replace `downloaded-key.json` with the actual downloaded filename:

   ```sh
   install -d -m 700 ~/.config/shipq
   mv ~/Downloads/downloaded-key.json ~/.config/shipq/play-service-account.json
   chmod 600 ~/.config/shipq/play-service-account.json
   ```

6. In [Play Console](https://play.google.com/console/), open **Users and permissions** and use the add-user flow. Google's API guide labels the control **Invite new users**, while the current Play Console help describes **Manage account**; use the control shown by your console. Enter the service account's `client_email` address from the JSON file. Do not paste the JSON itself into the console.
7. Prefer **App permissions** over account permissions. Account permissions apply to every app in the developer account; app permissions can be limited to the apps ShipQ manages. Add only those apps. One service account may be invited for multiple apps.
8. Grant the least permissions for the work you will do:

   - **Read-only state checks:** ShipQ calls `applications.tracks.releases.list`. Google's endpoint reference documents the `https://www.googleapis.com/auth/androidpublisher` OAuth scope, but does not publish a narrower endpoint-to-Console permission mapping. The least documented starting point is the per-app **View app information (read-only)** permission (`CAN_VIEW_NON_FINANCIAL_DATA` in the [permissions API](https://developers.google.com/android-publisher/api-ref/rest/v3/grants)). Treat this as the least documented permission to test, not as a guarantee that no Console configuration will require more.
   - **Production submission:** keep the read permission and also grant **Release to production, exclude devices, and use Play App Signing** (`CAN_MANAGE_PUBLIC_APKS`). ShipQ creates an edit, patches the production track, validates the edit, and commits it. Google's permission definition says this permission can create, edit, and roll out production releases, and Google's reference lists no narrower production-release permission.
   - **Companion testing tracks:** if you use ShipQ's optional `companionTracks`, also grant **Release apps to testing tracks** (`CAN_MANAGE_TRACK_APKS`) because ShipQ patches those tracks in the same edit.

9. After registering the Android app in ShipQ, use the dashboard guide's **Connection test** button or the MCP `shipq_setup_verify` tool. The test is read-only and rate-limited to once per minute, so it cannot prove production-release permission. Google Play verification is skipped until at least one Android app is registered.

</details>

<details>
<summary>App Store Connect API key: step-by-step</summary>

Official references: [creating API keys](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api), [generating tokens](https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests), [submitting an app](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app/), and [role permissions](https://developer.apple.com/help/app-store-connect/reference/account-management/role-permissions/).

1. Sign in to [App Store Connect](https://appstoreconnect.apple.com/) with an Admin account. Apple says team API keys are generated by an Admin.
2. Open **Users and Access** > **Integrations** > **App Store Connect API**, and make sure **Team Keys** is selected.
3. Click **Generate API Key** or the add (**+**) button, enter a reference name, and select the key's access role.
4. For ShipQ's full submission workflow, choose **App Manager**. Apple's submission guide lists Account Holder, Admin, or App Manager as the roles allowed to submit an app, so App Manager is the least privileged of those listed roles. Team keys can access all apps regardless of role; Apple does not offer app-scoped team keys.
5. Click **Generate**. Copy the **Key ID** and the **Issuer ID** shown on the Integrations page.
6. Download the private `.p8` key immediately. Apple makes the private key available for download only once and does not keep a copy.
7. Store the key in ShipQ's default location and restrict both files. Replace the example IDs with your values:

   ```sh
   install -d -m 700 ~/.appstoreconnect/private_keys ~/.config/shipq
   mv ~/Downloads/AuthKey_ABCD123456.p8 ~/.appstoreconnect/private_keys/AuthKey_ABCD123456.p8
   chmod 600 ~/.appstoreconnect/private_keys/AuthKey_ABCD123456.p8
   ```

   `~/.config/shipq/asc-credentials.json`:

   ```json
   {
     "key_id": "ABCD123456",
     "issuer_id": "00000000-0000-0000-0000-000000000000",
     "key_path": "~/.appstoreconnect/private_keys/AuthKey_ABCD123456.p8"
   }
   ```

   ```sh
   chmod 600 ~/.config/shipq/asc-credentials.json
   ```

   A relative `key_path` is resolved from the directory containing the JSON file, and `~` is accepted. If `key_path` is omitted, ShipQ looks for `~/.appstoreconnect/private_keys/AuthKey_<key_id>.p8`.

8. Use the dashboard guide's **Connection test** button or the MCP `shipq_setup_verify` tool. The App Store Connect probe is read-only: it requests `GET /v1/apps?limit=1`. It cannot prove that the key's role can submit an app.

ShipQ does not support Apple's individual API keys. ShipQ requires an issuer ID and always creates a team-key JWT payload using `iss`; Apple's individual keys use `sub` and do not use an issuer ID.

</details>

<details>
<summary>Common blockers and key leaks</summary>

- **Google service account key creation is blocked:** your organization may enforce `iam.disableServiceAccountKeyCreation` or `iam.managed.disableServiceAccountKeyCreation`. Google says this constraint is enforced by default for organizations created on or after May 3, 2024. Ask an organization administrator for an exempt project or another approved credential path; do not try to bypass the policy. See [Restrict IAM service account usage](https://docs.cloud.google.com/organization-policy/restrict-service-accounts).
- **The Google API was not enabled:** enable the Google Play Developer API in the same Google Cloud project that contains the service account.
- **Play Console permission is missing or has not propagated:** confirm that the exact service-account email appears in **Users and permissions** and that the permission is on the intended app, not only at account level or only on another app. Google's permissions API notes that developer-account-level permission changes may take up to 48 hours to propagate; it does not give a maximum propagation time for app-level grants.
- **Apple Key ID or Issuer ID is wrong:** copy both values again from **Users and Access** > **Integrations**. The Key ID must belong to the same `.p8` file used to sign tokens.
- **A key appears in chat, a screenshot, an issue, a commit, or a log:** treat it as exposed. Never attach key material to an issue or paste it into chat. Revoke an Apple key in App Store Connect ([Revoking API Keys](https://developer.apple.com/documentation/appstoreconnectapi/revoking-api-keys)) and delete the exposed Google service-account key in IAM ([Create and delete service account keys](https://docs.cloud.google.com/iam/docs/keys-create-delete)), then create and install a replacement.

</details>

A Google Play service account JSON file has this shape; use the downloaded file rather than typing private-key material by hand:

```json
{
  "type": "service_account",
  "client_email": "shipq@example.iam.gserviceaccount.com",
  "private_key": "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----\n"
}
```

For an app-specific Google key, use `~/.config/<app-name>/play-service-account.json` or the app's `playKeyPath` setting.

### 3. Connect MCP

The dashboard setup guide shows the exact JSON, Codex TOML, and setup prompt for the running installation and is the preferred source. For a source checkout after `npm run build`, configure your MCP client to run `node` with the absolute path to `dist/mcp/index.js`:

```json
{
  "mcpServers": {
    "shipq": {
      "command": "node",
      "args": ["/absolute/path/ShipQ/dist/mcp/index.js"]
    }
  }
}
```

For TOML-based clients, put the same command and arguments under `mcp_servers.shipq`. The MCP server uses stdio only and does not require the HTTP server. Its stdout is reserved for MCP messages.

For a downloaded app moved to `Applications`, the generated configuration uses the app itself as the runtime:

```json
{
  "mcpServers": {
    "shipq": {
      "command": "/Applications/ShipQ.app/Contents/MacOS/ShipQ",
      "args": ["/Applications/ShipQ.app/Contents/Resources/app.asar/dist-electron/src/mcp/index.js"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

If the app is in another folder, copy the exact values from its dashboard setup guide instead of editing this example by hand. If macOS is running the app from App Translocation or the DMG volume, the guide does not offer copyable configuration and asks you to move the app first.

### 4. Detect and register apps

Point discovery at the parent folder containing your app repositories:

```sh
shipq apps discover --root ~/Projects
```

If `--root` is omitted, ShipQ tries `SHIPQ_PROJECTS_ROOT`, then the parent folders of already registered apps. If none is available, discovery refuses to guess and asks for a folder. Discovery only returns candidates; it never registers apps automatically. Review each platform and identifier before adding it:

```sh
shipq apps add --slug example-ios --platform ios --bundle-id com.example.app --repo-path /path/to/repo
shipq apps add --slug example-mac --platform macos --bundle-id com.example.app --repo-path /path/to/repo --release-type MANUAL
shipq apps add --slug example-play --platform android --package-name com.example.app --repo-path /path/to/repo
shipq serve
```

Apple `build` values are App Store Connect build resource IDs. Android `build` values are versionCodes.

### 5. Build the menu-bar app

```sh
npm ci
npm run electron:dev    # development run
npm run electron:pack   # creates a local .app under release/
npm run electron:dist   # creates arm64 and x64 DMG and zip artifacts under release/
```

The desktop app is ad-hoc signed and unnotarized. Packaged builds do not contain the checkout path or a database. They resolve the database with the same rules as the CLI and MCP server.

Desktop behavior:

- If port 4780 is occupied, the app uses another loopback port.
- Closing the window leaves the app in the menu bar. Reopen it from the Dock or menu; quit with Cmd+Q or the menu command.
- The periodic worker starts five minutes after launch and then runs every five minutes. Store-state sync continues while global pause is on. If an app has `autoSubmit` enabled, a periodic run evaluates automatic submission only when every live safeguard passes. In a Finder-launched downloaded app, the shell write-approval variable is absent, so automatic submission cannot proceed to a live write.
- HTTP clients of the desktop monitor cannot edit apps or queues and cannot request dry-run or live ticks. New rejections can produce macOS notifications.
- When launched from Finder, credential variables set only in a shell may not be present.

## Safeguards

- Sync is read-only. It refreshes store state and can pause an app locally after rejection or warnings, but performs no store writes.
- `tick --dry-run` is the default mental model: it syncs and calculates what would be submitted without consuming the queue or writing to a store.
- A queue item is not eligible merely because it exists. It must be explicitly approved in advance, its app must not be paused, global pause must be off, the store slot must be free, and no active submission may exist.
- Live submission additionally requires `tick --live` (or the equivalent MCP/API confirmation) and `ASC_WRITE_APPROVED=1` or `PLAY_WRITE_APPROVED=1` in the same process environment. The environment variable does not replace operator approval of the queue item.
- Automatic submission is off for every app by default. If `autoSubmit` is enabled, only the approved head item can be submitted automatically, and the same slot, pause, preflight, and write-approval checks still apply.
- ShipQ re-checks state immediately before a write boundary. If the queue, app configuration, release policy, pause state, or slot changed, the write is blocked.
- After a remote write begins, failures are not blindly retried. If the outcome is uncertain, ShipQ blocks another submission of the same version/build until the store is manually compared and the item is resolved.
- Global pause and app pause are kill switches for future work only. They cannot cancel a request that has already been transmitted.
- Review contact information and metadata must already exist in the store consoles. ShipQ does not overwrite contact information. Notes may be empty when queued, but required localized notes must be present before submission. A failed preflight returns the item to queued state and clears its approval.
- Android `MANUAL` release type is unsupported and blocked; Play managed publishing settings are not changed automatically.

## CLI reference

Run `shipq --help` for the authoritative command list. Common operations:

```sh
shipq apps discover [--root DIR]
shipq apps list
shipq apps add --slug SLUG --platform ios|macos|android --repo-path PATH \
  (--bundle-id ID | --package-name ID) [--release-type AFTER_APPROVAL|MANUAL] [--play-key-path PATH]
shipq apps update ID [--auto-submit true|false] [--play-key-path PATH]
shipq apps pause ID
shipq apps resume ID

shipq queue add --app-id ID --version VERSION --build BUILD \
  [--notes '{"en":"Bug fixes."}'] [--keep-queued] \
  [--companion-tracks '{"wear:production":"1009"}']
shipq queue list
shipq queue check [ITEM_ID]
shipq queue approve ITEM_ID
shipq queue unapprove ITEM_ID
shipq queue reorder ITEM_ID POSITION
shipq queue cancel ITEM_ID
shipq queue set-companions ITEM_ID '{"wear:production":"1009"}'
shipq queue resolve ITEM_ID --as not-submitted|complete --confirm

shipq sync [--app-id ID]
shipq tick [--dry-run | --live] [--periodic]
shipq serve
shipq lock status
shipq lock clear --confirm
shipq webhook set HTTPS_URL
shipq webhook clear
shipq launchd render [--dry-run | --live]
shipq launchd status
```

By default, adding a queue item cancels older queued items for the same app and places the new item first; `--keep-queued` stacks it behind them. Changing notes, app paths, release settings, or other material input requires approval again. Android companion tracks are extra Play tracks (for example `wear:production`) with their own versionCodes.

`shipq launchd render` prints a launchd plist for a 300-second periodic dry run; `--live` must be selected explicitly. Render it again if the executable moves. ShipQ does not install the plist. The intended install location is `~/Library/LaunchAgents/com.jocoding.shipq.plist`. Login-shell environment variables and `PATH` are not automatically inherited by launchd. The rendered plist does not include a write-approval variable, so an operator must explicitly add that variable to the plist environment before automatic submission can use it. Do not put key contents or webhook URLs in the plist or repository.

## MCP reference

Tool results are available as `structuredContent`; call failures have `isError: true` and an error code.

Read-only and setup tools:

- `shipq_overview` — apps, slots, queue summary, global pause, worker state
- `shipq_apps_list` — registered apps
- `shipq_events_list` — recent audit events, newest first (`limit` 1–200)
- `shipq_reviews_list` — recent review cycles and statistics for one app
- `shipq_notifications_get` — notification preferences
- `shipq_setup_verify` — test store read access at most once per minute
- `shipq_lock_status` — inspect worker lock and process liveness
- `shipq_queue_check` — preflight one or all queued builds without store writes; Play checks are partial

Mutation tools:

- `shipq_apps_discover` — find candidates without registering them
- `shipq_apps_add` — register an app with exactly one `bundleId` or Android `packageName`; optional `releaseType` (default `AFTER_APPROVAL`) and `playKeyPath`
- `shipq_apps_update` — pause/resume, change `autoSubmit`, `releaseType`, or app-specific `playKeyPath`; policy changes clear queued approvals
- `shipq_queue_add` — queue a build with localized notes and optional `approved`, `keepQueued`, `companionTracks`
- `shipq_queue_update` — edit approval, position, notes, companion tracks, or cancel an item
- `shipq_queue_delete` — delete a queued or cancelled item locally
- `shipq_sync` — refresh one or all apps without submitting
- `shipq_tick_dry_run` — sync and preview the next submission
- `shipq_global_pause` — pause or resume future submissions globally
- `shipq_notifications_set` — update notification preferences
- `shipq_webhook_set` — set or clear an HTTPS notification webhook
- `shipq_lock_clear` — clear a dead worker lock only after `confirm: true`
- `shipq_queue_resolve` — after manual store verification, resolve an active item as `not_submitted` or `complete` with `confirmManualCheck: true`

`shipq_tick_live` requires a single numeric `appId`, `confirmLive: true`, pre-approved work, and the relevant store write approval in the MCP process environment. If that approval is missing, the tool is rejected before synchronization.

`shipq_queue_list` excludes complete and cancelled items unless `includeCompleted` or `includeCancelled` is true. When `appId` is omitted, queue listing, sync, and dry-run ticking apply to all registered apps.

## Local API

The CLI server binds to `127.0.0.1` and validates the `Host`, `Origin`, and `Sec-Fetch-Site` headers so other websites cannot drive the dashboard. JSON mutation bodies are objects and are size-limited. Important routes:

| Route | Behavior |
| --- | --- |
| `GET /api/overview` | App slots, queue summary, global pause, worker state |
| `GET /api/apps`, `POST /api/apps` | List or register apps |
| `PATCH /api/apps/:id` | Change pause, release, auto-submit, repo path, or Play key settings |
| `POST /api/apps/discover` | Read-only local project discovery, optional `root` |
| `GET /api/queue`, `POST /api/queue` | List or add queue items |
| `PATCH /api/queue/:id` | Approve, unapprove, cancel, reorder, or edit notes |
| `DELETE /api/queue/:id` | Delete a queued or cancelled item |
| `POST /api/queue/:id/resolve` | Resolve an active item after `confirm: true` and a valid outcome |
| `POST /api/sync` | Read-only store sync, optional `appId` |
| `POST /api/tick` | Dry-run by default; live requires both `dryRun: false` and `live: true` |
| `POST /api/settings/global-pause` | Set global pause with boolean `paused` |
| `GET /api/events` | Recent audit events |
| `GET /api/lock`, `POST /api/lock/clear` | Inspect or clear a dead worker lock |
| `GET /api/setup`, `POST /api/setup/verify` | Inspect credential setup and verify read access |
| `GET/POST /api/settings/notifications` | Read or update notification settings |

The desktop app runs a restricted monitor server. It permits dashboard reads, setup and notification operations, read-only sync, and global pause; it rejects app and queue editing plus dry-run/live tick requests from HTTP clients. Its internal periodic worker evaluates automatic submission under the same live safeguards; in a Finder-launched downloaded app the missing write approval prevents live submission.

## Credential lookup order

### App Store Connect

1. `ASC_KEY_ID`, `ASC_ISSUER_ID`, and `ASC_KEY_FILEPATH` environment variables. All three must be set together; a partial set is blocked so credentials from different teams are not mixed.
2. `~/.config/shipq/asc-credentials.json`
3. Legacy compatible `~/.blitz/asc-credentials.json`

The ShipQ file uses `key_id`, `issuer_id`, and optional `key_path`. If the standard ShipQ file exists but is malformed or incomplete, ShipQ does not fall through to the legacy file and instead reports credentials as not configured. After submission, ShipQ re-reads the version, review state, build linkage, and release type.

### Google Play

1. `GOOGLE_PLAY_JSON_KEY`
2. `GOOGLE_APPLICATION_CREDENTIALS`
3. `PLAY_SERVICE_ACCOUNT_FILE`
4. The app's `playKeyPath`
5. `~/.config/<app-name>/play-service-account.json`
6. A literal existing `json_key_file` path declared in `android/fastlane/Appfile` or `fastlane/Appfile` (the Ruby file is read as text, never executed)
7. Shared `~/.config/shipq/play-service-account.json`

A missing explicitly assigned app key is an error rather than a fallback. Use an app-specific service account or a deliberate shared ShipQ account. Copying an unrelated app's project key as a shared key is not recommended. If different app-level files share one service account, setup reports a warning without blocking. Authentication diagnostics include only the key path and the service-account email domain, never the full email address or private key.

ShipQ reads the production track and release lifecycle. If `PLAY_READ_EDIT_ID` is supplied, `edits.tracks` is also checked; because an edit belongs to one package, use it only for a single-app sync. Reads do not create an edit. If a first release cannot be established, or the 20-release list limit leaves the complete state unclear, ShipQ treats the slot as UNKNOWN and blocks submission. Live submission creates a new edit, validates the track, and commits with `changesInReviewBehavior=ERROR_IF_IN_REVIEW`. If a release is already in review, ShipQ does not cancel or resubmit it.

## Incident response

ShipQ uses one database across the CLI, server, MCP, desktop app, and launchd rendering. The location is resolved in this order: `SHIPQ_DB_PATH`, `SHIPQ_DB`, the absolute `databasePath` in `~/.config/shipq/config.json`, then the platform standard location. On macOS the standard location is `~/Library/Application Support/ShipQ/shipq.db`; on other desktop platforms it is the platform application-data location. In a source checkout with no configured or standard database, an existing `.data/shipq.db` is adopted in place and recorded in `config.json`; it is not copied. If only the legacy `.data/srq.db` exists, the existing consistent copy first creates `.data/shipq.db`, which is then adopted while the legacy file is left in place. If both the standard database and checkout database exist, ShipQ stops with an error instead of guessing. A missing configured target, malformed configuration, or non-absolute configured path is also an error. Do not copy just one file from a live WAL database as a backup.

`tick` and `sync` share a `.lock` file beside the database. If `busy` persists after an abnormal exit, inspect the PID in the lock with `shipq lock status` and compare the last store operation in the console. Only when the old process is definitely stopped should the lock be cleared with `shipq lock clear --confirm` or the equivalent confirmed API/MCP call.

Queued items are processed one per app in `position`, then `id` order among approved items. After fixing a rejection, sync the state and explicitly resume the app. `uncertain` means a response was lost or remote evidence is inconclusive. If there is no positive store evidence for that exact version and build, additional submission stays blocked. Do not bypass this by registering another arbitrary build. Recheck the store and use `queue resolve`:

```sh
shipq queue resolve ITEM_ID --as not-submitted --confirm
shipq queue resolve ITEM_ID --as complete --confirm
```

`not-submitted` is refused if the store already shows the same build submitted. `complete` requires matching store evidence for the same version.

Rejection pauses only the affected app and can send a macOS notification. Optional `SHIPQ_SLACK_WEBHOOK_URL` and `SHIPQ_DISCORD_WEBHOOK_URL` environment variables are supported; messages contain only the slug, platform, and pause reason.

## Development and contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Use mock stores and temporary databases; never use real store keys or a production `.data` database in tests. `npm test` requires 100% line, branch, and function coverage for the slot-policy, blockers, and review-statistics files. External store connectivity, actual review submission, and macOS notification delivery are outside the scope of local automated tests.

Please report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

ShipQ is released under the [MIT License](LICENSE).
