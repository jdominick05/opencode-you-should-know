# HANDOFF

## State

- Package version: `0.10.2`.
- `0.10.2` is live on npm and `latest`; the published artifact's SLSA provenance
  is verified (2026-12-10). The OIDC trusted publisher is active.
- Clean npm versions: `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0`, `0.6.0`,
  `0.7.0`, `0.8.0`, `0.8.1`, `0.9.0`, `0.10.0`, `0.10.1`, `0.10.2`. The
  pre-scrub `0.0.0-stage`, `0.1.0` and `0.1.1` are gone.
- `main` is at `22f25ae` (Record 0.10.2 live); protected, no direct pushes.
- The local plugin is `0.10.2`; server code, package and README are synced. The
  desktop app needs a restart to load the `0.10.2` GUI bundle.
- Global config: `maxTranscriptChars: 20000`; `maxChecks` removed (unlimited);
  `observerModel` is DeepSeek V4.1 Flash `#low`; `observerFallbackModel` is
  Claude Haiku 5.5 `#low`; `sideCallTimeoutMs: 119000`; `projects`/`exclude` as
  configured.
- `1.0.0` is the next milestone.

## Current slice: CLI/TUI (issue #67, unreleased)

- Branch `feat/67-cli-tui`; PR #77 is open for review. Do not bump the version
  in this PR; the feature release is `0.11.0`.
- Manual CLI/TUI readback is recorded in the PR: `/ysk-panel` rendered the
  status, tag, title, full explanation and five actions; Useful/Ask delivered,
  Knew recorded known, Not useful recorded negative, Dismiss cleared neutrally.
- Adds the `./tui` export (`tui.tsx`, pure `tui-model.js`), a composer status
  line, `/ysk-panel` (palette and slash), the five note actions, and a 30-second
  presence heartbeat. The TUI calls `YskRpc` only; the server still owns checks.
- `settings.js` now accepts `/ysk status` and normalizes a full `/ysk ...` string
  from a TUI host.
- Tests: 189; new deterministic demo: `node scripts/demo-tui.mjs` ->
  `RESULT tui ok`. CI runs the demo.
- Next: finish the real TUI readback, open the PR with the observed evidence,
  request review, and stop. The owner reserves the merge.

## What landed (0.10.2)

- The observer retries a failed side call on a **fresh check lease**. The primary
  attempt gets the full per-attempt timeout (up to 119s); on timeout/failure the
  lease is released and reacquired, then the fallback gets its own full timeout.
  A fallback never runs on the leftover 1-30s of the old lease.
- If the fresh lease cannot be acquired, the check records the final failure and
  stops. A single side call stays at or below 119s; a 180s single call remains
  invalid under the 120s lease.
- `observerFallbackModel` is optional; if unset, the fallback retries the primary
  model. A primary success skips the fallback; failures are recorded once after
  both attempts.
- `/ysk reset all` clears both the observer and fallback model overrides.
- Tests: 177, including lease reacquisition, fallback success/failure, reset-all
  and no duplicate side calls in the gap.

## What landed (0.10.1)

- Skipped checks are a non-green state: **observer unavailable** for no model,
  **waiting for context** for no transcript. Success clears the skip; failure
  outranks an older skip; the state merges across instances.
- 169 tests.

## What landed (0.10.0)

- Persistent desktop heartbeat: connecting, watching, checking, check failed,
  paused, out of scope, or the pending note. Watching means connected and
  eligible, not proof that checks succeed.
- Side-call failures and skips are recorded per session and merged across
  instances; the status poll shows them in the pill/menu.
- 166 tests.

## What landed (0.9.0)

- **Useful** and **Ask agent** deliver the note identically: desktop composer
  attachment and mobile `askPrompt`. Useful records the positive verdict; Ask
  stays neutral. A failed feedback write does not block delivery.
- 161 tests.

## What landed (0.8.1)

- Automatic checks subscribe to `session.execution.succeeded`, the confirmed
  end-of-turn event on remote sessions. `session.idle`, idle `session.status`
  and the `experimental.idle` hook remain as compatibility paths; no polling
  timer.
- 160 tests.

## What landed (0.8.0)

- Bounded feedback memory, useful/dismissed prompt examples, sticky desktop
  notes, five actions, mobile forms, presence adoption, unlimited checks and
  the existing token controls.
- Earlier 0.7.0: mobile forms, desktop presence, custom answers, `/ysk`,
  observer model, AFK, cross-instance lease, per-session/form storage.

## Next step

1. Restart the desktop app once to load the `0.10.2` GUI bundle.
2. 1.0.0: set the release criteria, flip the docs-check early-access marker to
   stable wording, publish `1.0.0`, and decide what to do with the old clean npm
   versions.
3. Keep the release docs pass; the handoff is tracked; no direct pushes.

## Decisions not to relitigate

- Observer retries use a fresh lease per attempt; each attempt gets the full
  per-attempt timeout. No split 55s budget, no fallback on the leftover lease,
  and no 180s single call under the 120s lease.
- A different `observerFallbackModel` is preferred over retrying the same model;
  the local config uses DeepSeek primary and Claude Haiku fallback.
- Skipped checks are non-green: observer unavailable (no model) or waiting for
  context (no transcript). Watching requires a real, non-failed check outcome.
- Green watching means connected, eligible, enabled and no known failure; check
  failed is the health signal. Mobile has no plugin pill slot.
- Useful and Ask deliver identically; only the feedback memory differs.
- The observer is event-driven: `session.execution.succeeded` is the primary
  trigger; idle/status and the hook are compatibility paths; no timer.
- Dismiss and Ask/custom are neutral; Useful/Not useful are explicit verdicts;
  Knew is known; AFK act/noise maps to useful/negative.
- Feedback memory is bounded, local, resettable in-context learning - not
  training, embeddings or a vector store. Strict persistence; a reset cannot be
  resurrected by a stale instance.
- Sticky desktop notes are plugin-local; one note per session; presence
  suppresses new forms and adopts queued notes.
- `maxChecks: 0` is unlimited; a positive value is optional; per-check cost is
  bounded by `maxTranscriptChars` and the cadence.
- Versioning: feature -> minor (`0.10.2` -> `0.11.0`), fix/docs -> patch
  (`0.10.x`), major -> `x.0.0`; do not ship a feature in a patch.
- The pre-scrub npm versions were removed; the clean versions stay; revisit at
  1.0.0.
- npm trusted publishing via OIDC; no tokens stored; old tokens revoked.
- Desktop note is the `ComposerPill`; mobile uses server forms; the native app
  does not load GUI plugins.
- License AGPL-3.0-or-later; cost examples use a generic premium row.

## Verification

```text
npm test
node scripts/demo.mjs
node scripts/demo-background.mjs
node scripts/demo-mobile.mjs
node scripts/demo-settings.mjs
node scripts/demo-afk.mjs
node scripts/demo-note.mjs
node scripts/demo-memory.mjs
node tools/docs-check.mjs
node tools/docs-check.mjs --self-test
npm run build:gui
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
node tools/privacy-scan.mjs .
npm pack --dry-run
```

## Known gaps

- The desktop app needs a restart to load the `0.10.2` GUI bundle; the server
  plugin is already reloaded.
- The heartbeat pill is desktop-only; mobile has no plugin pill slot.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- The feedback memory is global, not per project, and capped at 12 useful /
  12 dismissed examples.
- The old clean npm versions remain; final cleanup is deferred to 1.0.0.
