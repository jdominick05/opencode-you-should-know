# HANDOFF

## State

- Package version: `0.8.1`.
- `0.8.0` is live on npm and `latest`; `0.8.1` is the release in issue #43.
  After merge, `publish.yml` publishes it and `latest` moves to `0.8.1`. The
  OIDC trusted publisher is active.
- Clean npm versions: `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0`, `0.6.0`,
  `0.7.0`, `0.8.0`, and `0.8.1` on publish. The pre-scrub `0.0.0-stage`,
  `0.1.0` and `0.1.1` are gone.
- `main` is at `889c693` (Release 0.8.1); protected, no direct pushes.
- The local plugin has the execution-event server code; package metadata and
  README sync to `0.8.1` after publish. The desktop app needs a restart to load
  the `0.8.0` GUI bundle (five-action card).
- Global config: `maxTranscriptChars: 20000`; `maxChecks` removed (unlimited);
  `projects`/`exclude` as configured.
- `1.0.0` is the next milestone.

## In flight (issue #45)

- Branch: `feat/45-useful-delivery`;
  PR: https://github.com/jdominick05/opencode-you-should-know/pull/46.
- Useful and Ask agent deliver the same note. Desktop: both use one
  `attachNote` helper; Useful records `useful` through `dismiss`, Ask clears
  neutrally, and a failed Useful verdict keeps the pending card with the
  composer copy. Mobile: Useful prompts `askPrompt(note)` then records
  `useful`; Ask/custom text stay neutral and the note text is identical.
- Tests: 161 pass, including Useful prompt + verdict, identical Useful/Ask
  prompts, neutral custom Ask, and delivery despite a failed feedback write.
- Docs updated: README, `docs/how-it-works.md`, `docs/configuration.md`,
  `docs/troubleshooting.md`; `scripts/demo-mobile.mjs` proves the Useful
  delivery.
- Verification: `npm test` (161), all seven demos, docs-check and self-test,
  privacy scan and self-test, `npm run build:gui`.

## What landed (0.8.1)

- Automatic observer checks now subscribe unconditionally to the public
  `session.execution.succeeded` event, the confirmed end-of-turn signal on
  remote sessions. `session.idle` and idle `session.status` remain; the
  `experimental.idle` hook stays for compatibility.
- A live `/api/event` capture showed no idle/status event after execution, but
  `session.execution.succeeded` arrived after each parent turn. No polling
  timer was added.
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

1. Merge the `0.8.1` release PR (issue #43), run `publish.yml` on `main`, then
   verify `npm view opencode-you-should-know version` is `0.8.1` and provenance
   is present.
2. Restart the desktop app once to load the `0.8.0` GUI bundle (five-action
   card).
3. 1.0.0: set the release criteria, flip the docs-check early-access marker to
   stable wording, publish `1.0.0`, and decide what to do with the old clean npm
   versions.
4. Keep the release docs pass; the handoff is tracked; no direct pushes.

## Decisions not to relitigate

- The observer is event-driven: `session.execution.succeeded` is the primary
  trigger; idle/status and the hook are compatibility paths; no timer.
- Dismiss and Ask/custom are neutral; Useful/Not useful are explicit verdicts;
  Knew is known; AFK act/noise maps to useful/negative.
- Feedback memory is bounded, local, resettable in-context learning - not
  training, embeddings or a vector store. Strict persistence; a reset cannot be
  resurrected by a stale instance.
- Sticky desktop notes are plugin-local; one note per session; presence
  suppresses new forms and adopts queued notes; Dismiss/Ask are neutral.
- `maxChecks: 0` is unlimited; a positive value is optional; per-check cost is
  bounded by `maxTranscriptChars` and the cadence.
- Versioning: feature -> minor (`0.8.1` -> `0.9.0`), fix/docs -> patch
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

- The desktop app needs a restart to load the `0.8.0` GUI bundle; the server
  plugin is already reloaded.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- The feedback memory is global, not per project, and capped at 12 useful /
  12 dismissed examples.
- The old clean npm versions remain; final cleanup is deferred to 1.0.0.
