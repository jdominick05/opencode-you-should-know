# HANDOFF

## State

- Package version: `0.1.3`.
- `0.1.3` is live on npm and `latest`; the published artifact's SLSA
  provenance is verified. The OIDC trusted publisher for
  `jdominick05/opencode-you-should-know` is active.
- Issue #1 / PR #2 merged to `main` as `d184b81`; the 0.1.3 release landed as
  `2a131f9`.
- Issue #3, "Early access: label pre-1.0 and state the feature gaps", merged as
  `ca156b5`.
- Issue #7, "Observer state is clobbered when the plugin loads multiple
  instances", is PR #8 on `fix/7-state-race`. Session records and mobile forms
  now live under their own storage keys, so a stale instance cannot overwrite
  another instance's progress. `known`/`seen` stay in the global key and are
  merged on every write. No version bump; `0.1.3` remains live.
- `0.1.0`, `0.1.1` and the `0.0.0-stage` placeholder stay on npm until 1.0.0:
  the package is not being promoted yet, so there is no unpublish now.

## What landed

- Server plugin, RPC, desktop GUI part and prebuilt GUI bundle.
- Scope allowlist and `exclude`; parser/scope/observer/mobile tests (55).
- Background checks and the `You should know · checking…` pill; the idle hook
  does not hold the session open.
- `mobile.js`: local service discovery, push-device check, server question
  forms, form reply/cancel handling, and inbox pairing. The native app cannot
  load GUI plugins, so this path uses the local HTTP API and never the RPC.
- Forms persist under one `form:<id>` key each and survive plugin reloads;
  startup reconciliation reads the live form and inbox state and settles
  answered, cancelled or orphaned forms. A 0.1.3 `state.forms` array is migrated
  to per-form keys on first load.
- Observer reliability: session progress lives under one `session:<id>` key each
  and is reloaded before every check, with read-merge-write by newer
  `lastCheckAt` (higher `checks` on a tie). A stale instance can no longer roll
  back `checks`, drop another session, duplicate a budget, resurrect a removed
  form, or drop `known`/`seen`. A shrunk context resets the cadence high-water
  mark, and a waiting note is reconciled against
  `GET /api/session/:id/inbox`.
- The proving regression is "a stale instance cannot roll back session progress
  or reset the budget" in `test/observer.test.mjs`, plus "a form removed by one
  instance is not resurrected by a stale instance" in `test/mobile.test.mjs`.
- `scripts/demo-mobile.mjs` and `tools/docs-check.mjs`, both wired into CI.
- Release docs pass: README npm badge cache-buster and the HANDOFF version line
  are bound to `package.json`.
- Early-access docs: the README `Early access (pre-1.0)` status and
  "Not available until 1.0.0" gap list, CONTRIBUTING bug/feature/PR guidance,
  and the 0.x docs-check marker.

## Next step

1. Review and merge the issue #7 fix in PR #8 (`fix/7-state-race`); the
   session/form per-key storage and stale-write regressions are the proof.
2. Then 1.0.0: set the release criteria, flip the docs-check requirement from
   the early-access marker to stable wording, and decide what to do with the
   old npm versions.
3. Keep the release docs pass for every release.

## Decisions not to relitigate

- 0.x presents as "Early access (pre-1.0)"; npm dist-tags stay unchanged and
  nothing is unpublished before 1.0.0.
- The observer is project-allowlisted, not global.
- The pretty note is a desktop GUI `ComposerPill`; other clients fall back to
  the host's synthetic-message card.
- The native mobile app gets a server form only when a push device is
  registered; the plugin never creates a form without a device.
- Mobile uses the local HTTP API, not the plugin RPC.
- Unknown and free-text form answers mean dismiss; they never throw.
- `0.0.0-stage`, `0.1.0` and `0.1.1` stay on npm until 1.0.0; the package is not
  being promoted yet, so there is no unpublish now.
- The GUI bundle is committed; rebuild it when `gui.tsx` changes.
- License is AGPL-3.0-or-later.
- Releases use npm trusted publishing; no token is stored in CI.
- Cost examples use a generic premium-model row, not third-party product names.

## Verification

```text
npm test
node scripts/demo.mjs
node scripts/demo-background.mjs
node scripts/demo-mobile.mjs
node tools/docs-check.mjs
node tools/docs-check.mjs --self-test
npm run build:gui
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
node tools/privacy-scan.mjs .
npm pack --dry-run
```

## Known gaps

- The mobile card layout is host-controlled and cannot be styled by the plugin.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- Pre-1.0 cleanup: decide what to do with the old npm versions at 1.0.0.
