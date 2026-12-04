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
  instances", merged as `8987b24` (PR #8). Session records and mobile forms now
  live under their own storage keys, so a stale instance cannot overwrite
  another instance's progress. `known`/`seen` stay in the global key and are
  merged on every write. No version bump; `0.1.3` remains live.
- Issue #9, "Add a per-session check lease across plugin instances", merged as
  `df88500` (PR #11). A non-forced check takes a cross-instance lease in a
  user-specific OS temp directory (uid on POSIX, a short hash of the username
  elsewhere; one contender file per owner with an expiry) before it reads the
  session record, so only one plugin copy can spend a side call or post a note
  and form. The root and per-session directories are owner-only (`0700`). The
  oldest filesystem write time wins, tie-broken by owner, so a delayed writer
  cannot displace an acquired lease; losers delete only their own file, and
  expired contenders are ignored and pruned after a grace period. The side call
  is bounded at 90 seconds, below the lease TTL, and a timed-out call cannot
  post a late note. The lease is released on every exit. The inbox pre-check
  also adopts a plugin note another instance queued even when this instance's
  `waiting` map was empty. The proving tests are "two instances starting
  together run one check, one note and one form" in `test/mobile.test.mjs`,
  "100 parallel contenders elect exactly one winner", "a delayed writer cannot
  displace an acquired lease", "a contender that wrote first wins even when it
  reads second", and "different OS users get different lease roots and acquire
  independently" in `test/lease.test.mjs`, "a side call past the timeout posts
  nothing and releases the lease" in `test/mobile.test.mjs`, and "a live lease
  makes a second instance skip the check" in `test/observer.test.mjs`.
- Issue #10, "Add /ysk to view and change observer settings", merged as
  `91e082e` (PR #12). `/ysk` is a real plugin command registered
  with `ctx.command.transform`; it shows status/help, sets bounded integers and
  booleans, adds/removes/sets absolute project paths, and resets one key or all.
  Overrides live under one versioned `settings` storage key and are applied over
  `ctx.options` at startup and before every check, without rewriting
  `opencode.json`. Each write re-reads and merges the latest record, so a stale
  instance cannot drop a newer setting. The entire read-merge-write holds a
  `settings:write` mtime lease (5-second TTL, brief retry) so commands in
  different sessions/instances cannot overwrite each other; a failed lock throws
  and the command posts "could not be saved" without updating local settings.
  The command posts a synthetic card with
  `metadata.kind = "settings"` and `resume: false`, which the observer skips.
  Concurrency: OpenCode's command registry is a map keyed by name, so all three
  loaded instances register `ysk` and one invocation runs one handler; the
  registrations also keep the command alive when one instance exits. A short
  per-invocation command lease in `lease.js` is the fallback if a host ever
  executes duplicate handlers: it reuses the check lease's mtime election with a
  key of `command:<session>:<sha256(prompt text)[:16]>` and a 5-second TTL. The
  text key lets `/ysk` and `/ysk maxChecks 7` run in parallel while duplicate
  handlers for one invocation elect one winner; expired contenders are ignored
  and pruned after the grace period, never unlinked by another contender. A
  private OpenCode 2.4.3 server's
  `GET /api/command` listed `ysk` exactly once. Tests:
  `test/settings.test.mjs`, including the three-instance command test.
- Issue #13, "Add an optional observer model", is PR #14 on
  `feat/13-observer-model`
  (https://github.com/jdominick05/opencode-you-should-know/pull/14).
  `observerModel` accepts `"providerID/modelID"` (first `/`
  splits, optional `#variant`) or `{ providerID, id, variant? }`, normalised by
  one helper in `settings.js` shared with `/ysk`. Set, `callSideModel` passes it
  to `generate.text` and skips the session/default lookup; a configured-model
  failure logs and posts no note instead of falling back. Unset keeps the
  session model. `/ysk observerModel <provider/model>` sets the override,
  `reset observerModel` clears it, and status shows the model or `same as
  session` with the existing override marker. The object override rides the
  existing versioned settings record, merge and `settings:write` lease.
  Proving tests: the four model-selection cases in `test/observer.test.mjs`,
  and set/status/reset/refusal, reload and two-instance merge in
  `test/settings.test.mjs`. `scripts/demo-settings.mjs` runs a fake side call on
  the override and another after reset. CI exposed a race in the existing mobile
  reload test; it now waits for the persisted form write before reloading.
- `0.1.0`, `0.1.1` and the `0.0.0-stage` placeholder stay on npm until 1.0.0:
  the package is not being promoted yet, so there is no unpublish now.

## What landed

- Server plugin, RPC, desktop GUI part and prebuilt GUI bundle.
- Scope allowlist and `exclude`; parser/scope/observer/mobile/lease/settings
  tests (101).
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
  `GET /api/session/:id/inbox`. Non-forced checks also take a cross-instance
  `lease.js` contender lease before the record load (oldest file write time
  wins), with a 90-second side-call timeout under the 120-second TTL, and the
  same inbox read adopts a synthetic note another instance queued while this
  instance's `waiting` was empty.
- The proving regressions are "a stale instance cannot roll back session
  progress or reset the budget" in `test/observer.test.mjs`, "a form removed by
  one instance is not resurrected by a stale instance" in `test/mobile.test.mjs`,
  "100 parallel contenders elect exactly one winner" in `test/lease.test.mjs`,
  and "two instances starting together run one check, one note and one form" in
  `test/mobile.test.mjs` for the lease. Settings are proved by "a change applies
  to the next check without a reload", "two instances see a newer write and a
  stale instance does not clobber it", "settings persist across a plugin reload"
  and "three instances expose one command, post one card and write once" in
  `test/settings.test.mjs`.
- `settings.js`: versioned overrides, command parsing, bounds/path validation,
  the observer-model normaliser, status/help text, and merge/apply helpers.
  `/ysk` is registered by every instance, guarded by a short command lease, and
  posts a settings-kind synthetic card. The observer ignores settings cards in
  the transcript, the inbox waiting map and the ignored-note heuristic.
- `observerModel`: optional model for the side call, from `opencode.json` or
  `/ysk`, normalised to `{ providerID, id, variant? }`. Unset uses the session
  model; invalid config is logged and ignored; an invalid command is refused; a
  configured-call failure returns no note without falling back.
- `scripts/demo-mobile.mjs`, `scripts/demo-settings.mjs` and
  `tools/docs-check.mjs`, all wired into CI.
- Release docs pass: README npm badge cache-buster and the HANDOFF version line
  are bound to `package.json`.
- Early-access docs: the README `Early access (pre-1.0)` status and
  "Not available until 1.0.0" gap list, CONTRIBUTING bug/feature/PR guidance,
  and the 0.x docs-check marker.

## Next step

1. Review and merge issue #13 on `feat/13-observer-model`; the model-selection
   tests and `scripts/demo-settings.mjs` are the proof.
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
- The cross-instance check lease uses one contender file per owner under a
  user-specific, hashed per-session directory in the OS temp directory, not
  `ctx.storage`; storage has no compare-and-swap, so a get-then-set lease can be
  taken twice. The root is keyed by uid on POSIX and a username hash elsewhere,
  both it and the session directory are `0700`, the oldest filesystem write
  time wins, no contender unlinks another's file, and the side call is capped
  below the lease TTL.
- Settings overrides live in one versioned `settings` plugin-storage key and are
  applied over the `opencode.json` options. The config file is never written;
  `reset` returns to it. Every write holds the `settings:write` mtime lease while
  it reads, merges and writes the latest record, so a stale or concurrent
  instance cannot replace a newer write, and every check re-reads the record so
  another instance sees a change without a reload.
- `/ysk` is registered by every plugin instance. OpenCode's command registry is
  a map keyed by name, so duplicate registrations collapse and an invocation
  runs one handler; keeping all registrations means the command survives one
  instance exiting. The short command lease is a second guard, not the primary
  dedupe, and it uses the same mtime election as checks rather than a fixed-file
  create/unlink race. Its key includes a hash of the prompt text so separate
  commands in one session do not block each other. The status card uses
  `metadata.kind = "settings"` so the observer's inbox and ignored-note paths do
  not treat it as a note.
- `observerModel` is global, not per-session or auto-selected. A configured
  model that fails at call time posts no note rather than falling back to the
  session model, because a silent fallback can turn a cheap-observer choice into
  premium spend. The override is an ordinary settings key and keeps the same
  versioned merge and `settings:write` lease.
- Status and confirmations show counts and override keys only, never project
  paths, tokens or secrets.
- Side-call timeout tradeoff: a call that exceeds 90 seconds is counted against
  `maxChecks` and posts nothing. The abort signal is passed to the generate API
  where supported; otherwise the late result is ignored. This is deliberate: it
  keeps a check from outliving its 120-second lease and stops a stale note from
  landing after the session moved on. The recommended 20k transcript makes a
  90-second call abnormal.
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
node scripts/demo-settings.mjs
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
