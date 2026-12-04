# HANDOFF

## State

- Package version: `0.1.2`.
- `0.1.2` is live on npm and the OIDC trusted publisher for
  `jdominick05/opencode-you-should-know` is active.
- `0.1.0`, `0.1.1` and the `0.0.0-stage` placeholder still exist on npm.
- Issue #1 (native mobile fallback) is in progress on
  `feat/1-mobile-fallback`; PR is
  https://github.com/jdominick05/opencode-you-should-know/pull/2. Do not push
  to `main`.
- `main` is unprotected until `rulesets/main.json` is applied.

## What landed

- Server plugin, RPC, desktop GUI part and prebuilt GUI bundle.
- Scope allowlist and `exclude`; parser/scope/observer/mobile tests (44).
- Background checks and the `You should know · checking…` pill; the idle hook
  does not hold the session open.
- `mobile.js`: local service discovery, push-device check, server question
  forms, form reply/cancel handling, and inbox pairing. The native app cannot
  load GUI plugins, so this path uses the local HTTP API and never the RPC.
- Observer reliability: a shrunk context resets the cadence high-water mark
  (the live case went from 418 to 142 assistant messages), and a waiting note
  is reconciled against `GET /api/session/:id/inbox` so a missed delivery event
  cannot block checks forever (the live inbox was empty).
- `scripts/demo-mobile.mjs` and `tools/docs-check.mjs`, both wired into CI.
- Release docs pass: README npm badge cache-buster and the HANDOFF version line
  are bound to `package.json`.

## Next step

1. Review and merge issue #1 after CI and `node tools/pr-ready.mjs <n> --wait`.
2. Apply `rulesets/main.json` and recreate the labels: `slice`, `adversarial`,
   `refactor`, `dependencies`, if still pending.
3. For the next release: bump `package.json` and the lock, update the README
   badge `&v=<version>`, update this handoff, run `node tools/docs-check.mjs`,
   then publish through the OIDC workflow.
4. Unpublish `0.1.0`, `0.1.1` and `0.0.0-stage` with the owner's npm 2FA.

## Decisions not to relitigate

- The observer is project-allowlisted, not global.
- The pretty note is a desktop GUI `ComposerPill`; other clients fall back to
  the host's synthetic-message card.
- The native mobile app gets a server form only when a push device is
  registered; the plugin never creates a form without a device.
- Mobile uses the local HTTP API, not the plugin RPC.
- Unknown and free-text form answers mean dismiss; they never throw.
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
- `0.1.0`, `0.1.1` and `0.0.0-stage` must still be unpublished with the owner's
  2FA.
- A plugin restart does not recover an already-created mobile form; the form is
  tracked only while the server process holds the pending note.
