# HANDOFF

## State

- Package version: `0.7.0`.
- `0.6.0` is live on npm. `0.7.0` is the release in issue #33; after merge,
  `publish.yml` publishes it and `latest` moves to `0.7.0`. The OIDC trusted
  publisher for `jdominick05/opencode-you-should-know` is active.
- The pre-scrub versions are gone: `0.0.0-stage`, `0.1.0` and `0.1.1` were
  unpublished. The registry has `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0` and
  `0.6.0`, and adds `0.7.0` on publish.
- `main` is protected; no direct pushes. Issues and PRs are the workflow.
- Issue #35 (`feat/35-feedback-memory`): bounded feedback memory; PR #36.
  This branch is unreleased and does not change the package version.

## What landed (issue #35, unreleased)

- Bounded in-context learning: one global feedback entry list of
  `{ key, text, verdict, at }`; prompt views hold at most 12 useful and 12
  dismissed examples, `text` is `tag: line` capped at 120 chars. The full-line
  `key` drives dedupe/move/known removal, and the newest `at` wins across
  instances. The read-merge-write holds a short `memory:write` lease and merges
  only pending local mutations, not a stale snapshot; evicted/known-removed
  entries cannot come back. Explicit verdicts use a strict save: a failed read
  or write keeps the pending mutation, returns failure to the tool, and leaves
  the desktop note actionable. `/ysk reset memory` also requires a successful
  shared-state read before writing; a read failure reports failure and preserves
  another instance's known/seen entries.
- Feedback sources: desktop **Useful** = useful, **Not useful** = dismissed,
  **Knew this** = known, **Ask agent**/**Dismiss** = neutral clear with no
  verdict; mobile `useful` = useful, `not_useful` = dismissed, `know` = known,
  `ask`/custom/`dismiss` = neutral; AFK adds `you_should_know_feedback` with
  `{ line, verdict: "useful" | "not_useful" }`.
- Observer prompt adds "Notes this person found useful (prefer similar)" and
  "Notes this person dismissed (avoid similar)" beside the existing seen/known
  sections.
- `/ysk memory` shows useful/dismissed/known/seen counts only; `/ysk reset
  memory` clears useful/dismissed while `known`/`seen` stay. A reset marker stops
  a stale instance from merging pre-reset examples back in. `/ysk reset all`
  remains settings-only.
- `scripts/demo-memory.mjs` proves a useful and a dismissed example reach the
  observer prompt, then resets memory; it is wired into CI.
- Docs explain in-context learning, bounds, reset, Dismiss neutrality and the
  small per-check token increase.

## What landed (0.7.0)

- Server observer, desktop pill/card and prebuilt GUI bundle; project allowlist
  and `exclude`; 129 tests.
- Unlimited checks: `maxChecks` defaults to `0`; a positive `1..200` is an
  optional safety cap. Status shows `checks: N` when unlimited and
  `checks: N / cap` when capped. The token controls stay
  `maxTranscriptChars` (recommended 20000), `minMessages: 8`, `every: 6`, the
  one-note-per-session guard, ignored-note backoff, the check lease and
  `observerModel`. Cost docs give per-check and per-100-message estimates; an
  uncapped session's total cost scales with its length.
- Native mobile fallback: a server question form (**Useful** / **Ask agent** /
  **Knew this** / **Not useful** / **Dismiss**) when a push device is
  registered, plus form reply/cancel and exact inbox pairing.
- Desktop presence: the GUI sends a `presence` heartbeat for the mounted session;
  the server stores the last desktop activity in shared plugin storage. A session
  with desktop presence in the last 90 seconds does not get a new mobile form.
  Presence never cancels an existing form or the inbox note; an existing form is
  left for the person to dismiss.
- Custom form answers: exact `useful`/`ask`/`know`/`not_useful`/`dismiss` keep
  their meaning; any other non-empty string is forwarded to the agent as an
  `ask` with the person's text; an empty answer dismisses.
- Sticky desktop notes: a desktop note is plugin-local under shared
  `desktop-note:<sessionID>` state, not a queued session message. It survives
  normal prompts, image pastes and plugin reloads until **Useful**, **Ask
  agent**, **Knew this**, **Not useful** or **Dismiss**. Ask attaches it to the
  composer and clears the pending note; the agent sees it only when the person
  sends. Dismissal is bound to the displayed line, so a forced replacement is
  not deleted by a stale card. A pending note blocks new non-forced checks. A
  queued inbox note is adopted into this state on desktop presence; its inbox
  item and paired form are cancelled.
- Per-session and per-form storage: stale plugin instances cannot roll back
  checks, drop forms or reset the per-session check count. The 0.1.3 whole-state
  layout migrates on first load.
- Cross-instance check lease: one contender file per owner under a user-specific
  `0700` temp directory, oldest filesystem write wins, no cross-owner unlink. A
  90-second side call sits under the 120-second lease.
- `/ysk`: status/help, bounded settings, project add/remove/set, reset. Overrides
  live in versioned plugin storage over `opencode.json` and survive reloads;
  every write is serialized by a `settings:write` lease.
- Optional `observerModel`: `provider/model` or
  `{ providerID, id, variant? }`. Unset keeps the session model; a configured
  failure posts no note rather than falling back.
- AFK mode: global `afk` toggle (`/ysk afk on|off`). While on, a new note is sent
  to the main agent as one session prompt with the tag, line, explanation and
  triage instructions: call `you_should_know_mark_known` if already known, act
  if valid and actionable, or say it is noise. No inbox note, `waiting` marker
  or mobile form is created; a failed prompt falls back to the normal path.
  Existing pending notes are not auto-triaged. AFK adds one main-agent turn per
  note and can make changes unattended.
- Early-access docs: README status and the "Not available until 1.0.0" list,
  plus the release docs gate (badge cache-buster and handoff version).

## Next step

1. Merge the `0.7.0` release PR (issue #33), run `publish.yml` on `main`, then
   verify `npm view opencode-you-should-know version` is `0.7.0` and provenance
   is present.
2. Then 1.0.0: set the release criteria and flip the docs-check early-access
   marker to stable wording.
3. Keep the release docs pass for every release.

## Decisions not to relitigate

- 0.x presents as "Early access (pre-1.0)"; npm dist-tags stay unchanged. The
  pre-scrub versions `0.0.0-stage`, `0.1.0` and `0.1.1` were removed; only clean
  versions remain.
- Versioning is feature-driven while pre-1.0: a feature bumps the minor
  (`0.7.0` -> `0.8.0`), a fix or docs-only release bumps the patch
  (`0.7.x`), and a major release is `x.0.0`. Do not ship a feature in a patch.
  The `0.1.x` history predates this rule.
- The observer is project-allowlisted, not global.
- The desktop note is a GUI `ComposerPill` backed by plugin-local
  `desktop-note:<sessionID>` state. It stays pending until Ask, Knew this or
  Dismiss and is not a queued session message; other clients use synthetic
  messages and the native app uses server forms.
- Mobile uses the local HTTP API, not the plugin RPC; no form without a push
  device.
- The desktop GUI is the preferred surface: its presence heartbeat suppresses
  new mobile forms. Presence is per session, held in shared plugin storage so
  every loaded instance sees it, and lasts about 90 seconds. Presence leaves an
  existing form and inbox note alone, except that a queued plugin note is adopted
  into desktop state with its paired form and inbox item cancelled.
- Exact form answers `ask`, `know` and `dismiss` keep their meaning. Any other
  non-empty string is the person's custom answer and goes to the agent as an
  `ask` instruction; an empty answer dismisses.
- Session and form state are per-key; the cross-instance lease is a filesystem
  election because `ctx.storage` has no compare-and-swap.
- `/ysk` registers in every instance; the host keys commands by name; a short
  command lease is the duplicate-handler fallback.
- `observerModel` is global; a failed configured call does not fall back to the
  session model.
- There is no default total check cap: `maxChecks: 0` is unlimited. A positive
  `1..200` is an optional safety stop. Per-check and per-session cost are bounded
  by `maxTranscriptChars` and the cadence, not by a hard default check count.
- A side call over 90 seconds is counted as a check and posts nothing; the abort
  signal is passed where supported.
- AFK is a global manual toggle for new notes only. The main agent triages with
  its own model, context and tools; `observerModel` still only affects the side
  call. A prompt failure falls back to the inbox note/form. AFK can make changes
  while the person is away, so it is opt-in and documented.
- Dismiss and Ask are neutral. They clear/attach a note but record no feedback;
  only explicit **Useful**/AFK acting records useful and only explicit
  **Not useful**/AFK noise records dismissed. Asking often means "verify this
  suspect note", not "this helped", so it must not reinforce false positives.
- Feedback memory is in-context examples, not training, embeddings, a vector
  store or external storage. It is global, bounded, merged by `noteKey` and
  resettable with `/ysk reset memory`; `reset all` stays settings-only.
- The GUI bundle is committed; rebuild it when `gui.tsx` changes.
- License is AGPL-3.0-or-later; releases use npm trusted publishing.
- Cost examples use a generic premium-model row, not third-party product names.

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

- The mobile card layout is host-controlled and cannot be styled by the plugin.
- A mobile form created before the first desktop presence heartbeat is left for
  the person to dismiss; presence suppresses new forms only.
- Feedback memory is global, not per project, and capped at 12 useful/12
  dismissed examples.
- The docs-check early-access marker flips to stable wording at 1.0.0.
