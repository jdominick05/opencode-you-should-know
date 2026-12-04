# HANDOFF

## State

- Package version: `0.1.3`.
- `0.1.2` is live on npm. `0.1.3` is the release prepared in issue #4; after
  merge, `publish.yml` publishes it and `latest` moves to `0.1.3`. The OIDC
  trusted publisher for `jdominick05/opencode-you-should-know` is active.
- `0.1.0`, `0.1.1` and the `0.0.0-stage` placeholder stay on npm until 1.0.0:
  the package is not being promoted yet, so there is no unpublish now.
- Issue #1 / PR #2 merged to `main` as `d184b81`. Issue #3 (early access) is
  next on `docs/3-early-access`. Do not push to `main`.

## What landed

- Server plugin, RPC, desktop GUI part and prebuilt GUI bundle.
- Scope allowlist and `exclude`; parser/scope/observer/mobile tests (51).
- Background checks and the `You should know · checking…` pill; the idle hook
  does not hold the session open.
- `mobile.js`: local service discovery, push-device check, server question
  forms, form reply/cancel handling, and inbox pairing. The native app cannot
  load GUI plugins, so this path uses the local HTTP API and never the RPC.
- Forms persist in plugin state across reloads; startup reconciliation reads the
  live form and inbox state and settles answered, cancelled or orphaned forms.
- Observer reliability: a shrunk context resets the cadence high-water mark
  (the live case went from 418 to 142 assistant messages), and a waiting note
  is reconciled against `GET /api/session/:id/inbox` so a missed delivery event
  cannot block checks forever (the live inbox was empty).
- `scripts/demo-mobile.mjs` and `tools/docs-check.mjs`, both wired into CI.
- Release docs pass: README npm badge cache-buster and the HANDOFF version line
  are bound to `package.json`.

## Next step

1. Merge the 0.1.3 release PR (issue #4), run `publish.yml` on `main`, then
   verify `npm view opencode-you-should-know version` is `0.1.3` and provenance
   is present.
2. Issue #3, "Early access: label pre-1.0 and state the feature gaps"
   (https://github.com/jdominick05/opencode-you-should-know/issues/3), branch
   `docs/3-early-access`.
3. Before 1.0.0: decide what to do with the old npm versions; keep the release
   docs pass for every release.

## Decisions not to relitigate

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
```

## Known gaps

- The mobile card layout is host-controlled and cannot be styled by the plugin.
- Pre-1.0 cleanup: decide what to do with the old npm versions at 1.0.0.
