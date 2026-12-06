# HANDOFF

## State

- Package version: `0.8.0`.
- `0.8.0` is live on npm and `latest`; the published artifact's SLSA provenance
  is verified (2026-12-05).
- Clean npm versions: `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0`, `0.6.0`,
  `0.7.0`, `0.8.0`. The pre-scrub `0.0.0-stage`, `0.1.0` and `0.1.1` are gone.
- `main` is at `d454509` (Release 0.8.0); protected, no direct pushes.
- The local plugin install is `0.8.0`; server code, package and README are
  synced. The desktop app needs a restart to load the 0.8.0 GUI bundle
  (five-action card).
- Global config: `maxTranscriptChars: 20000`; `maxChecks` removed (unlimited);
  `projects`/`exclude` as configured.
- `1.0.0` is the next milestone.

## In flight (issue #41)

- Branch: `fix/41-observer-idle-events`;
  PR: https://github.com/jdominick05/opencode-you-should-know/pull/42.
- Automatic checks subscribe unconditionally to the public events:
  `session.execution.succeeded` is the primary confirmed end-of-turn trigger;
  `session.idle` and idle `session.status` are also accepted. The
  `experimental.idle` hook stays for compatibility.
- A live `/api/event` capture showed no idle/status event after execution, but
  `session.execution.succeeded` arrived after each parent turn. No polling
  timer was added.
- All triggers share `checking.begin`, the check lease, the session record and
  the pending-note guards, so one turn cannot spend two side calls.
- Tests: 160 pass, including an event trigger with a successful hook,
  busy/retry non-triggers, an execution-started non-trigger and hook+event
  dedupe.
- Docs updated: README, `docs/configuration.md`, `docs/how-it-works.md`.
- Verification: `npm test` (160), all seven demos, docs-check and self-test,
  privacy scan and self-test, `npm run build:gui`.

## What landed (0.8.0)

- Feedback memory: bounded in-context entries `{ key, text, verdict, at }`;
  the observer prompt includes "prefer similar" useful examples and "avoid
  similar" dismissed examples beside the known/seen sections.
  - **Useful** positive; **Not useful** negative; **Knew this** known;
    **Ask agent/custom text** and **Dismiss** neutral; AFK act/noise maps to
    useful/negative.
  - `memory:write` lease; pending-mutation-only merge (evicted/known entries
    cannot be resurrected); strict read/write (failures reported, notes kept);
    reset marker; `/ysk memory` counts and `/ysk reset memory`.
- Sticky desktop notes: plugin-local `desktop-note:<sessionID>` state; survives
  prompts, image pastes and reloads; five actions on the card; presence adopts
  queued inbox notes and leaves existing forms to the user.
- Unlimited checks: `maxChecks` defaults to `0`; a positive value is an optional
  safety cap. Token controls: 20k transcript, first at 8, every 6, one-note
  guard, ignored-note backoff, optional `observerModel`.
- Earlier 0.7.0: mobile forms, desktop presence, custom answers, `/ysk`,
  observer model, AFK, cross-instance lease, per-session/form storage.
- 154 tests; seven demos; docs check and privacy scan pass.

## Next step

1. Review and merge issue #41 (PR #42) with the head-bound gate; do not bump the
   version or publish from the PR.
2. Restart the desktop app once to load the 0.8.0 GUI bundle (five-action card).
3. 1.0.0: set the release criteria, flip the docs-check early-access marker to
   stable wording, publish 1.0.0, and decide what to do with the old clean npm
   versions.
4. Keep the release docs pass; the handoff is tracked; no direct pushes.

## Decisions not to relitigate

- Dismiss and Ask/custom are neutral; Useful/Not useful are explicit verdicts;
  Knew is known; AFK act/noise maps to useful/negative.
- Feedback memory is bounded, local, resettable in-context learning — not
  training, embeddings or a vector store. Strict persistence; a reset cannot be
  resurrected by a stale instance.
- Sticky desktop notes are plugin-local; one note per session; presence
  suppresses new forms and adopts queued notes; Dismiss/Ask are neutral.
- `maxChecks: 0` is unlimited; a positive value is optional; per-check cost is
  bounded by `maxTranscriptChars` and the cadence.
- Versioning: feature -> minor (`0.8.0` -> `0.9.0`), fix/docs -> patch
  (`0.8.x`), major -> `x.0.0`; do not ship a feature in a patch.
- The pre-scrub npm versions were removed; the clean versions stay; revisit at
  1.0.0.
- npm trusted publishing via OIDC; no tokens stored; old tokens revoked.
- Desktop note is the `ComposerPill`; mobile uses server forms; exact form
  answers keep their meaning and custom text is an ask.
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

- The desktop app needs a restart to load the 0.8.0 GUI bundle; the server plugin
  is already reloaded.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- The feedback memory is global, not per project, and capped at 12 useful /
  12 dismissed examples.
- The old clean npm versions remain; final cleanup is deferred to 1.0.0.
