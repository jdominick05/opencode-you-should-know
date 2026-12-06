# HANDOFF

## State

- Package version: `0.9.0`.
- `0.8.1` is live on npm and `latest`; `0.9.0` is the release in issue #48.
  After merge, `publish.yml` publishes it and `latest` moves to `0.9.0`. The
  OIDC trusted publisher is active.
- Clean npm versions: `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0`, `0.6.0`,
  `0.7.0`, `0.8.0`, `0.8.1`, and `0.9.0` on publish. The pre-scrub
  `0.0.0-stage`, `0.1.0` and `0.1.1` are gone.
- `main` is at `7244514` (Release 0.9.0); protected, no direct pushes.
- The local plugin has the `0.9.0` server and GUI code; package metadata and
  README sync to `0.9.0` after publish. The desktop app needs a restart to load
  the new GUI bundle.
- Global config: `maxTranscriptChars: 20000`; `maxChecks` removed (unlimited);
  `projects`/`exclude` as configured.
- `1.0.0` is the milestone after the heartbeat pill (#47).

## In flight (issue #47)

- Branch `feat/47-heartbeat-pill`: a persistent desktop `ComposerPill`
  heartbeat. Enabled, eligible and idle shows `You should know · watching` with
  a pulsing dot that respects `prefers-reduced-motion`; a check keeps
  `checking…`; a pending note is unchanged; disabled shows `You should know ·
  paused`; an unanswered status poll shows `You should know · connecting…` with
  a static gray dot; a child or out-of-scope session shows
  `You should know · out of scope`; and a failed last check shows
  `You should know · check failed` with a static amber dot. `status` now returns
  `enabled`, `eligible`, `lastSuccessAt`, `lastErrorAt`, `failures` and
  `lastError`; the status poll merges the stored session record so another
  instance's failure or recovery is visible. Watching means connected and
  eligible, not that checks succeed. Desktop-only; no mobile pill or synthetic
  heartbeat message.
- 165 tests; GUI bundle rebuilt (`dist/gui-experimental.cjs`). Review findings
  on reachability and scope fixed, failure state added; awaiting the new review.
  No package version bump.

## What landed (0.9.0)

- **Useful** and **Ask agent** deliver the note identically: the desktop
  attaches the same composer note and focuses it; mobile sends the same
  `askPrompt` to the main agent. The only difference is feedback: Useful
  records a positive example, Ask records nothing.
- Delivery is primary: a failed useful feedback write does not block the
  desktop composer copy or the mobile prompt.
- GUI bundle rebuilt; 161 tests, including identical Useful/Ask prompts and the
  failed-write delivery path.

## What landed (0.8.1)

- Automatic observer checks subscribe unconditionally to the public
  `session.execution.succeeded` event, the confirmed end-of-turn signal on
  remote sessions. `session.idle` and idle `session.status` remain; the
  `experimental.idle` hook stays for compatibility, with no polling timer.
- All triggers share `checking.begin`, the check lease, the session record and
  the pending-note guards; one turn cannot spend two side calls.
- 160 tests, including hook-succeeds event triggers, busy/retry and
  execution-started non-triggers, and hook+event dedupe.

## What landed (0.8.0)

- Feedback memory: bounded entries `{ key, text, verdict, at }`; useful and
  dismissed prompt examples; **Useful**/**Not useful** explicit, **Knew this**
  known, **Ask agent**/custom text and **Dismiss** neutral; AFK act/noise maps
  to useful/negative.
- `memory:write` lease; pending-mutation-only merge; strict read/write; reset
  marker; `/ysk memory` counts and `/ysk reset memory`.
- Sticky desktop notes, five actions, mobile forms, presence adoption.
- Unlimited checks (`maxChecks: 0`); token controls: 20k transcript, first at
  8, every 6, one-note guard, ignored-note backoff, optional `observerModel`.
- Earlier 0.7.0: mobile forms, desktop presence, custom answers, `/ysk`,
  observer model, AFK, cross-instance lease, per-session/form storage.

## Next step

1. Merge the `0.9.0` release PR (issue #48), run `publish.yml` on `main`, then
   verify `npm view opencode-you-should-know version` is `0.9.0` and provenance
   is present.
2. Restart the desktop app once to load the `0.9.0` GUI bundle.
3. Start the desktop heartbeat pill (#47): persistent "watching" state, the
   existing checking/note states, and a paused/hidden state when disabled.
   Mobile has no plugin pill slot; do not simulate one with synthetic messages.
4. 1.0.0: set the release criteria, flip the docs-check early-access marker to
   stable wording, publish `1.0.0`, and decide what to do with the old clean npm
   versions.

## Decisions not to relitigate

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
- Versioning: feature -> minor (`0.9.0` -> `0.10.0`), fix/docs -> patch
  (`0.9.x`), major -> `x.0.0`; do not ship a feature in a patch.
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

- The desktop app needs a restart to load the `0.9.0` GUI bundle; the server
  plugin is already reloaded.
- The heartbeat pill (#47) is on `feat/47-heartbeat-pill`; after merge the
  desktop app needs a restart to load it. It is desktop-only.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- The feedback memory is global, not per project, and capped at 12 useful /
  12 dismissed examples.
- The old clean npm versions remain; final cleanup is deferred to 1.0.0.
