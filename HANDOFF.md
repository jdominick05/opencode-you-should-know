# HANDOFF

## State

- Package version: `0.10.1`.
- `0.10.1` is live on npm and `latest`; the published artifact's SLSA provenance
  is verified (2026-12-06). The OIDC trusted publisher is active.
- Clean npm versions: `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0`, `0.6.0`,
  `0.7.0`, `0.8.0`, `0.8.1`, `0.9.0`, `0.10.0`, `0.10.1`. The pre-scrub
  `0.0.0-stage`, `0.1.0` and `0.1.1` are gone.
- `main` is at `5cd4ac3` (Record 0.10.1 live); protected, no direct pushes.
- The local plugin is `0.10.1`; server code, package and README are synced. The
  desktop app needs a restart to load the `0.10.1` GUI bundle.
- Global config: `maxTranscriptChars: 20000`; `maxChecks` removed (unlimited);
  `projects`/`exclude` as configured.
- `1.0.0` is the next milestone.

## In flight (issue #61)

- Branch `fix/61-observer-retry`: one check can make a primary and a fallback
  side-call attempt, each with the full `sideCallTimeoutMs` (max 119s). The
  fallback is not given a leftover ~30s/1s slice: after primary failure the
  check lease is released and reacquired, so the fallback gets a fresh lease and
  its own full budget. If reacquisition fails, the check records a failure and
  does not run the fallback on the stale lease. `observerFallbackModel` selects
  a different fallback model; unset retries the primary. The persisted session
  record advances before the side call, so another instance skips the reacquire
  gap.
- **Rejected:** splitting 119s into ~55s + ~55s (below the known 90s failure
  point) and running the fallback on the leftover 30s/1s lease. A single 180s
  side call remains invalid under the 120s lease; never set
  `sideCallTimeoutMs: 180000`.
- 177 tests; GUI bundle rebuilt. Awaiting review; no package version bump.

## What landed (0.10.1)

- Skipped checks are now recorded instead of looking healthy:
  `lastSkipAt`, `skipReason` and consecutive `skips` live in the session record
  and merge across instances.
- `no-model` shows **observer unavailable** with a static amber dot;
  `no-context` shows **waiting for context** with a static gray dot. Neither is
  green. A successful check clears the skip; a failure outranks an older skip.
- The menu explains the skip reason and still shows the last success/error.
- 169 tests, including no-context, no-model, skip -> success, skip -> error,
  cross-instance skip/recovery and pill precedence.

## What landed (0.10.0)

- Persistent desktop `ComposerPill` heartbeat: cached note, connecting (static
  gray) until a status response, paused when disabled, out of scope for an
  excluded or child session, checking while a check runs, check failed (static
  amber) after a side-call error, and watching (green pulse) only when
  connected, eligible, enabled and not failed.
- Watching means connected and eligible, not proof that checks succeed. A
  failed side call records `lastErrorAt`, `lastError` and consecutive
  `failures`; the next successful check clears them. A skipped side call does
  not count as success.
- The status poll merges the shared session record, so a failure or skip
  recorded by another instance is visible and a recovery clears it.
- Per-session eligibility mirrors `maybeCheck`; child and excluded sessions are
  out of scope. Desktop only; no mobile plugin pill.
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

1. Restart the desktop app once to load the `0.10.1` GUI bundle.
2. 1.0.0: set the release criteria, flip the docs-check early-access marker to
   stable wording, publish `1.0.0`, and decide what to do with the old clean npm
   versions.
3. Keep the release docs pass; the handoff is tracked; no direct pushes.

## Decisions not to relitigate

- Skipped checks are a non-green state: observer unavailable (no model) or
  waiting for context (no transcript). Watching requires a real, non-failed
  check outcome.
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
- Versioning: feature -> minor (`0.10.1` -> `0.11.0`), fix/docs -> patch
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

- The desktop app needs a restart to load the `0.10.1` GUI bundle; the server
  plugin is already reloaded.
- The heartbeat pill is desktop-only; mobile has no plugin pill slot.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- The feedback memory is global, not per project, and capped at 12 useful /
  12 dismissed examples.
- The old clean npm versions remain; final cleanup is deferred to 1.0.0.
