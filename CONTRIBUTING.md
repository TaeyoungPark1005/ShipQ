# Contributing

## Setup

```sh
npm ci
npm run build
npm test
```

Node.js 24.12 or newer is required.

## Testing rules

- Run `npm test` before sending a change.
- Use mock stores, temporary databases, and fake credential material only.
- Never test with real App Store Connect keys, Google Play service account keys, production store apps, or a real `.data` database.
- Do not commit keys, database files, plist files, local paths, or webhook URLs.

Changes that touch submission safeguards need tests. This includes approval state, dry-run/live selection, write-approval environment checks, slot and pause checks, uncertain outcomes, lock recovery, and manual resolution. A safeguard change without coverage is not ready.

Keep pull requests focused and describe which paths were verified locally.
