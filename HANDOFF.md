# HANDOFF

## State

- Package version: `0.19.0`.
- `0.18.0` is live on npm (`0.19.0` ready to publish through `.github/workflows/publish.yml` via OIDC trusted publishing after this release PR merges).
- Clean npm versions: `0.1.2`, `0.1.3`, `0.1.4`, `0.4.0`, `0.5.0`, `0.6.0`,
  `0.7.0`, `0.8.0`, `0.8.1`, `0.9.0`, `0.10.0`, `0.10.1`, `0.10.2`, `0.11.0`,
  `0.11.1`, `0.12.0`, `0.13.0`, `0.14.0`, `0.15.0`, `0.16.0`, `0.17.0`,
  `0.17.1`, `0.17.2`, `0.18.0` (live), and `0.19.0` (releasing). The pre-scrub
  `0.0.0-stage`, `0.1.0` and `0.1.1` are gone.
- `main` is at `b60424e` (namespaced `/ysk:*` slash commands, PR #158);
  protected, no direct pushes.
- The local plugin is synced to `0.19.0` (34 files verified by SHA-256); the
  Psychoscript GUI plugin is enabled and verified live in OpenCode Desktop.
- Compatibility: the Psychoscript GUI requires OpenCode Desktop 2.6.4+
  (contract 1.22) and shipped starting in `0.18.0`. `0.17.2` is the last legacy
  Electron GUI release; older Desktop users must pin
  `opencode-you-should-know@0.17.2` and not update to `0.18.0` or later. There
  is no dual-host mode.
- Global config: `maxTranscriptChars: 20000`; `maxChecks` removed (unlimited);
  `observerModel` is DeepSeek V4.1 Flash `#low`; `observerFallbackModel` is
  Claude Haiku 5.5 `#low`; `sideCallTimeoutMs: 119000`; `projects`/`exclude` as
  configured.
- `1.0.0` is the next milestone.

## What landed (0.19.0)

- **README, social preview and docs overhaul (#147/#148, #151/#152, #153/#154):**
  - GitHub-dark README hero (`docs/assets/hero.svg`, all text outlined to
    vector paths), sharp amber pixel YSK (`docs/assets/ysk-pixel.svg`), and
    1280×640 social preview (`docs/assets/social-preview.png`).
  - Compacted `README.md` into a user-facing overview with real OpenCode
    Desktop screenshots (`docs/assets/desktop-example.png`,
    `docs/assets/desktop-afk-status.png`,
    `docs/assets/desktop-slash-commands.png`) and split deep material into task
    guides under `docs/` indexed by `docs/README.md`.
- **Visible `/ysk` command feedback, AFK visibility and Desktop popover polish (#155/#156):**
  - `settings.js` adds `formatCommandSummary`, `formatCommandDescription`, and
    `commandNoticeKind`; `index.ts` records a short-lived (10-minute TTL)
    per-session `command-notice:<sessionID>` and skips `ctx.session.synthetic`
    when Desktop/TUI presence is active (keeping `/ysk` output out of the
    session inbox and LLM context, with synthetic fallback for headless/mobile
    clients or storage failures).
  - `YskRpc.status` exposes optional `afk` and `lastCommand` with one-shot
    cross-instance settings refresh when an unseen command notice arrives (zero
    `SETTINGS_KEY` reads during idle status polls) and refresh on `presence`.
  - Desktop (`gui/model.ts`, `gui/init.ts`) and CLI/TUI (`tui-model.js`,
    `tui.tsx`) show `You should know · watching · AFK` (Desktop `warning`
    icon/tone) when AFK is on, pop command confirmation/error/info toasts, and
    display AFK status plus the latest `/ysk` command output in both the status
    popover and the pending-note card (and `/ysk-panel`).
  - Polished Desktop note card and status popover under Psychoscript contract
    1.22 (`ui.badge`, framed `surface-1` containers, single-line basis
    timestamp, aligned two-row actions) and fixed 0.18.0 doc inaccuracies.
- **Namespaced `/ysk:*` slash commands (#157/#158):**
  - Registered all 16 subcommands/settings directly as `/ysk:*` slash commands
    from one declarative `YSK_COMMANDS` table in `settings.js` while keeping
    `/ysk ...` backward-compatible.
- 290 plain Node tests, 15 deterministic demos, `docs-check`, `sync-local`, and
  `privacy-scan` all pass.

## What landed (0.18.0)

- Desktop GUI migrated from the legacy Electron `.cjs` bundle to a Psychoscript
  folder plugin for OpenCode Desktop 2.6.4+ (GUI contract 1.22):
  `gui/plugin.toml`, `gui/init.ts`, `gui/model.ts`; `exports["./gui-experimental"]`
  points to `./gui/plugin.toml`, and `gui` is in package `files`.
- `ctx.AddComposerPill` + `renderMenu` restore the composer pill and note card:
  health states (note / connecting / paused / out of scope / checking /
  check-failed / waiting-for-context / observer-unavailable / watching) and
  actions Useful, Ask agent, Knew this, Known, good catch, Not useful, Dismiss.
- Useful and Ask attach via `Composer.AttachNote` + `Composer.Focus`; Useful
  records `useful`; Ask is neutral; Knew calls `markKnown`; Not useful records
  `not_useful`; Dismiss is neutral; Known, good catch records `useful` then marks
  known. `Popover.Close()` closes the pill popover; RPC failures keep the note
  and show `Toast.Error`; status poll is 1.5s, presence every 30s and at start.
- Watching is honest: green `circle-check` / `success` only when reachable,
  enabled, eligible, not checking and with no failure/skip. Contract 1.22 has no
  CSS injection, so the old pulsing CSS dot is replaced by capsule icon/tone.
- Removed the legacy `dist/gui-experimental.cjs`, `gui.tsx`, `vite.config.ts`,
  `build:gui` and Vite dev dependencies; 285 tests, 15 demos including
  `demo-gui`; the sync-local self-test covers `gui/`.
- Compatibility gate: Desktop 2.6.4+ / contract 1.22; this is the breaking
  pre-1.0 minor `0.18.0`, not a 0.17.x patch. `0.17.2` is the legacy pin for
  older Desktop. README, docs, troubleshooting and HANDOFF state the minimum
  and the no-dual-host rule.

## What landed (0.17.2)

- Hash-only AFK id map and legacy migration (issue #135, PR #136; released
  in `0.17.2`): persisted `afk-note-ids` entries are now
  `{ id, sessionID, key, tag, at }`, where `key` is the SHA-256 hex of the
  normalized note line, computed server-side with `node:crypto` — the map
  stores no note text. The note line is recorded in `seen` and global state
  is persisted before the AFK prompt, and the hash-only id-map entry is
  persisted before the prompt carries the id. Resolution checks the
  in-memory registry first, then the persisted map for the exact id in the
  exact session, then the line in `seen` whose hash matches the map key (the
  stored tag wins), so an id delivered by one plugin instance still resolves
  through another instance or after a restart. An unknown or pruned id, or
  an entry whose line has left `seen`, still records nothing; retry with a
  distinctive part of the line then. Maps written by `0.17.1`, whose entries
  still hold the note line, are migrated on the first read or write after
  upgrade under the `afk-note-ids:write` lease: each line is replaced by its
  hash key and the map is rewritten, so the old text leaves shared storage
  instead of surviving until pruned. Upgrade caveat: a still-running
  `0.17.1` instance can write `{line}` entries back into the same shared
  `afk-note-ids` key after that migration, and `0.17.2` cannot prevent an
  old writer from doing so — mixed `0.17.1`/`0.17.2` instances are not a
  guarantee that legacy note text is gone. Restart or upgrade every
  OpenCode service/plugin instance to `0.17.2` before relying on the
  migration to remove old note text. `seen`/`known`/feedback still persist
  bounded note lines for dedupe and learning, unchanged.
- Deterministic demo: `node scripts/demo-afk-id.mjs` ->
  `RESULT afk-id ok` (now covering hash-only persistence, resolution via
  `seen`, and legacy `0.17.1` map migration).

## What landed (0.17.1)

- Shared AFK note ids (issue #127, PR #130; released in `0.17.1`): the
  issuing instance still assigns the short generation-tagged note id from
  its in-memory registry, and also persists each issued id before the AFK
  prompt is sent to a bounded shared map in plugin storage (the last 200
  ids, each with its session, line and tag, written as a read-merge-write
  under the shared write lease). Tool resolution checks the in-memory
  registry first, then that persisted map for the exact id in the exact
  session, so an id delivered by one plugin instance resolves through
  another instance or after a restart instead of being refused as unknown.
  An id that is unknown or has been pruned from the bounded map still
  records nothing; retry with a distinctive part of the line then.
- Deterministic demo: `node scripts/demo-afk-id.mjs` ->
  `RESULT afk-id ok` (now covering cross-instance and restart resolution
  from the persisted id map).

## What landed (0.17.0)

- Observer context fidelity (issue #121, PR #122; narrowed-matcher fix
  issue #123, PR #124; released in `0.17.0`): answers the person gives
  through a question, form, permission, approval or confirmation tool are
  the person's own decisions, so they stay in the transcript as
  `[person answered] …` lines (capped at 400 characters) however many tool
  calls follow; a normal older tool output is still omitted, and the side
  prompt treats those lines as authoritative and must not claim the person
  did not decide something they answered.
- Repository SHA guidance: the prompt says to verify both SHAs come from
  the same repository and the same line of history before calling evidence
  stale: a consumer's pinned dependency revision is what its build uses, so
  a dependency's `main` moving does not invalidate the consumer's gate, and
  an A/B comparison is stale only if its two sides differ by more than the
  change under test. That guidance is prompt-only — there is no extracted
  `repo@sha` table.
- Narrowed person-input matcher (#123): `isPersonInputTool` matches only
  the exact known person-input names after taking the final namespace
  segment and splitting camelCase/separators, instead of any contained
  token. Machine-shaped names such as `check_permission` follow the normal
  recency/tail rules and are never rendered as `[person answered]`.
- Repo-only tooling since `0.16.0`: the #117 local-install sync
  (`node tools/sync-local.mjs`, PR #118) copies the package's published
  files to the local plugin directory; `tools/` stays out of the npm
  `files` list, so it ships in no release.
- Deterministic demo: `node scripts/demo-context.mjs` ->
  `RESULT context ok`.

## What landed (0.16.0)

- AFK note ids (issue #76, PR #112, released in `0.16.0`): AFK delivery
  assigns a short generation-tagged note id (`note id: n17-g1`) from a
  bounded in-memory registry kept only for that session; ids are never
  persisted, and the generation tag plus a registry-wide monotonic
  sequence mean an id from a previous plugin lifetime, or from before a
  session was evicted from the bounded registry, can never alias a new
  note. An unknown id records nothing.
- Tools by id with line fallback: the AFK prompt tells the main agent it
  may pass `{ id }` to `you_should_know_mark_known` /
  `you_should_know_feedback` instead of reproducing the exact line; a
  distinctive part of the line works as `line` too (typographic
  punctuation does not need to be exact), and that line fallback covers a
  plugin restart, when the id is unknown.
- Presence-aware prompt: when the person appears present (recent
  desktop/TUI presence or a recent user message), the AFK prompt drops
  the "do not wait for me" away wording, says the person is present, and
  tells the agent to confirm before destructive or irreversible actions;
  otherwise it keeps the away wording.
- Deterministic demo: `node scripts/demo-afk-id.mjs` ->
  `RESULT afk-id ok`.

## What landed (0.15.0)

- Known, good catch (issue #75, PR #105; failure-safe ordering fix issue
  #107, PR #108; released in `0.15.0`): a sixth action on every client
  marks the note line known (so the topic is not offered again) and records
  a `useful` feedback entry (so similar styles are preferred), then clears
  the pending note without delivering it. The stored verdict stays
  `useful` — no new storage verdict or schema.
- Ordering is server-side in one composite (`recordKnownUseful` in
  `index.ts`) and is failure-safe in both steps: it records `useful`
  first, so a failed useful write leaves prior feedback and `known`
  unchanged with the note pending for a retry; then it marks known
  preserving that just-recorded entry (older feedback for the line is
  still removed and `seen` is still cleared) under a strict persist, so a
  failed known write leaves the useful entry stored, `known` unset and the
  note pending. A retry re-records the useful entry for the same key (no
  duplicate) and converges to known + useful, and the note is cleared only
  after both writes succeed. The cross-instance merge keeps the
  deliberately kept entry alongside `known` (re-pended as post-known for
  that merge); feedback recorded before a topic otherwise became known is
  dropped, and a later plain **Knew this** still removes it.
- Clients: the desktop card has a **Known, good catch** button calling
  `dismiss` with verdict `known_useful` (`dist/gui-experimental.cjs`
  rebuilt); the CLI/TUI panel adds key `g` (known + useful, no delivery);
  native mobile adds a sixth form choice mapping to the same composite and
  delivering nothing; the `you_should_know_feedback` tool gains a
  `known_useful` enum value (`useful`/`not_useful` unchanged). `/ysk memory`
  counts the action as useful and the topic as known, and the observer
  prompt shows the line in both the useful and known sections.
- Deterministic demo: `node scripts/demo-good-catch.mjs` ->
  `RESULT good-catch ok`.

## What landed (0.14.0)

- Note basis (issue #74, PR #100, released in `0.14.0`): `callSideModel`
  captures the transcript snapshot's newest message timestamp as the note's
  optional `basedOnAt` (omitted when no timestamp exists); `formatNoteBasis`
  in `lib.js` renders *Based on the session up to …*.
- The basis line shows in the synthetic/formatted note, the AFK prompt, the
  desktop card, the CLI/TUI panel and the mobile form description. The RPC
  note schema gained optional `basedOnAt`; older notes without it render
  unchanged.
- Deterministic demo: `node scripts/demo-based-on.mjs` ->
  `RESULT based-on ok`.

## What landed (0.13.0)

- Note freshness (issue #73, PR #93; status-only fix issue #95, PR #96,
  released in `0.13.0`): a deterministic freshness re-check re-reads only
  messages newer than the transcript snapshot before any delivery path
  (AFK, desktop, synthetic or mobile).
- Status-only drop rule: only an explicit status note is ever dropped — one
  that says something is not merged/started/run/missing/opened/pushed/
  closed/shipped/pending, where a later block shares its anchor (a
  PR/issue number, a file path, or a backticked command) with a matching
  merge/check-pass/fix signal and no unresolved negation. Caveat and
  limitation notes are always delivered, however they are worded and even
  when a later block claims an explicit fix.
- Visible stale-drop list: drops are persisted as a `staleDropped` count plus
  the last 10 dropped status notes and shown by `/ysk memory`;
  `/ysk reset memory` clears them while `known`/`seen` stay. The bounded
  list only ever contains status notes.
- Concurrency-safe counter: pending stale-drop increments are applied to the
  stored count under the write lease and cleared only after a successful
  write, so concurrent drops by two instances both count.
- Deterministic demo: `node scripts/demo-stale.mjs` -> `RESULT stale ok`.

## What landed (0.12.0)

- Transcript fidelity (issue #80, PR #88, released in `0.12.0`): the most
  recent five tool calls append a short tail of their outcome, tool inputs
  get larger budgets for recent calls with exact omission markers, each
  message is capped before the global transcript cut, and the side prompt
  no longer raises caveats the assistant already handled unless the plan
  was dropped or contradicted.
- Best-effort redaction: tool inputs and recent tool output/error tails pass
  through `redactSecrets` before truncation, replacing common secret shapes
  with `[redacted]`. This is not a guarantee; `projects`/`exclude` remain
  the real boundary for which sessions are read.
- Tests: 204; deterministic demo: `node scripts/demo-transcript.mjs` ->
  `RESULT transcript ok`.

## What landed (0.11.1)

- Transcript ordering fix (issue #68, PR #78, released in `0.11.1`): the
  transcript builder now preserves interleaved text and tool part order within
  an assistant message instead of grouping all text before all tools.
- Tests: 190, including the interleaved text/tool order regression test.

## What landed (0.11.0)

- First-class CLI/TUI panel (issue #67, released in `0.11.0`): the `./tui`
  export (`tui.tsx`, pure `tui-model.js`), a composer status line showing the
  same states as the desktop pill, `/ysk-panel` (command palette and slash,
  with `/ysk-note` as an alias), the five note actions, and a 30-second
  presence heartbeat. The TUI calls `YskRpc` only; the server still owns
  checks and never runs a check from the TUI heartbeat.
- TUI **Useful** and **Ask agent** deliver the note as a prompt immediately
  (the terminal has no composer-attachment API); **Useful** records a positive
  example, **Ask** is neutral, **Knew this** records the topic, **Not useful**
  records a negative example, and **Dismiss** clears without a verdict.
- `settings.js` accepts `/ysk status` and normalizes a full `/ysk ...` string
  from a TUI host.
- Tests: 189; deterministic demo: `node scripts/demo-tui.mjs` ->
  `RESULT tui ok`. Manual CLI/TUI readback is recorded in PR #77.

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

1. Owner uploads `docs/assets/social-preview.png` in GitHub Settings → Social
   preview, then 1.0.0: set the release criteria, flip the docs-check
   early-access marker to stable wording, publish `1.0.0`, and decide what to do
   with the old clean npm versions.
2. Keep the release docs pass; the handoff is tracked; no direct pushes.

## Decisions not to relitigate

- Desktop GUI is Psychoscript `gui/plugin.toml` (contract 1.22) for OpenCode
  Desktop 2.6.4+; no legacy Electron bundle or dual-host mode. 0.18.0 is the
  breaking minor for this migration; 0.17.2 is the legacy pin for older Desktop.
- The GUI has no CSS pulsing dot under contract 1.22; health is capsule
  icon/tone, with green watching only when reachable, enabled, eligible, not
  checking and no failure/skip.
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
  Knew is known; Known, good catch records `useful` first, then marks known
  preserving it (failure-safe in both steps), storing a `useful` verdict
  with no delivery; AFK act/noise maps to useful/negative.
- Feedback memory is bounded, local, resettable in-context learning - not
  training, embeddings or a vector store. Strict persistence; a reset cannot be
  resurrected by a stale instance.
- Freshness drops are a deterministic heuristic, not a model call, and are
  never silent: `/ysk memory` shows the stale-dropped count and notes. Only
  explicit status notes are ever dropped; caveat and limitation notes are
  always delivered, even on an explicit fix signal, so the bounded dropped
  list only ever contains status notes.
- Sticky desktop notes are plugin-local; one note per session; presence
  suppresses new forms and adopts queued notes.
- `maxChecks: 0` is unlimited; a positive value is optional; per-check cost is
  bounded by `maxTranscriptChars` and the cadence.
- AFK note ids are generation-tagged; the issuing instance keeps them in
  memory and also persists them to a bounded shared map in plugin storage
  (the last 200 ids) storing only the id, its session, a SHA-256 hash of the
  normalized line, and the tag — never the note text (#135) — so another
  instance or a restarted one resolves the exact id for the exact session
  via the line in `seen` (#127); `you_should_know_mark_known` /
  `you_should_know_feedback` accept `{ id }` with a distinctive-line
  fallback, and an unknown or pruned id, or one whose line has left `seen`,
  records nothing. Legacy `0.17.1` maps holding note lines are migrated to
  the hash-only form on the first read or write after upgrade. The AFK
  prompt wording is presence-aware.
- Versioning: feature -> minor (`0.18.0` -> `0.19.0`), fix/docs -> patch
  (`0.18.x`), major -> `x.0.0`; do not ship a feature in a patch. A host
  compatibility break is called out in the minor's docs/release notes (0.18.0
  requires Desktop 2.6.4+; 0.17.2 stays the legacy pin).
- Person-input tool outputs are durable `[person answered]` lines at any
  age (400-char cap); only the exact known person-input names qualify
  (#123), and the side prompt treats them as authoritative. Repository SHA
  guidance is prompt-only; there is no extracted `repo@sha` table.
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
node scripts/demo-afk-id.mjs
node scripts/demo-note.mjs
node scripts/demo-memory.mjs
node scripts/demo-tui.mjs
node scripts/demo-transcript.mjs
node scripts/demo-stale.mjs
node scripts/demo-based-on.mjs
node scripts/demo-good-catch.mjs
node scripts/demo-context.mjs
node scripts/demo-gui.mjs
node tools/docs-check.mjs
node tools/docs-check.mjs --self-test
node tools/sync-local.mjs --self-test
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
node tools/privacy-scan.mjs .
npm pack --dry-run
```

## Known gaps

- Upgrade caveat for `0.17.2`: its migration sanitizes legacy `{line}`
  entries in the shared `afk-note-ids` map on read/write, but a
  still-running `0.17.1` instance can write `{line}` entries back into the
  same shared key afterwards, and `0.17.2` cannot prevent an old writer
  from doing so. Mixed `0.17.1`/`0.17.2` instances do not guarantee legacy
  note text is gone; restart or upgrade every OpenCode service/plugin
  instance to `0.17.2` before relying on the migration.
- Older Desktop users stay on the `0.17.2` legacy Electron GUI pin.
  `sync-local` does not prune stale files in the local install; the stale
  legacy files were moved out of the active local install on 2026-12-18.
- The desktop status pill is desktop-only; mobile has no plugin pill slot.
  Contract 1.22 has no CSS style hook, so the old pulsing heartbeat dot is a
  static icon/tone now.
- The docs-check early-access marker flips to stable wording at 1.0.0.
- The feedback memory is global, not per project, and capped at 12 useful /
  12 dismissed examples.
- The old clean npm versions remain; final cleanup is deferred to 1.0.0.
