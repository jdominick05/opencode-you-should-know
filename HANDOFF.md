# HANDOFF

## State

- Package version: `0.1.4`.
- `0.1.3` is live on npm. `0.1.4` is the release in issue #15; after merge,
  `publish.yml` publishes it and `latest` moves to `0.1.4`. The OIDC trusted
  publisher for `jdominick05/opencode-you-should-know` is active.
- `0.0.0-stage`, `0.1.0` and `0.1.1` stay on npm until 1.0.0: the package is not
  being promoted yet, so there is no unpublish now.
- `main` is protected; no direct pushes. Issues and PRs are the workflow.

## What landed (0.1.4)

- Server observer, desktop pill/card and prebuilt GUI bundle; project allowlist
  and `exclude`; 101 tests.
- Native mobile fallback: a server question form (**Ask agent** / **Knew this** /
  **Dismiss**) when a push device is registered, plus form reply/cancel and
  exact inbox pairing.
- Per-session and per-form storage: stale plugin instances cannot roll back
  checks, drop forms or reset the `maxChecks` budget. The 0.1.3 whole-state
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
- Early-access docs: README status and the "Not available until 1.0.0" list,
  plus the release docs gate (badge cache-buster and handoff version).

## Current slice (issue #17, AFK mode)

- Branch: `feat/17-afk-mode`, from `b3cd30f` (0.1.4). Version stays `0.1.4`;
  no publish.
- New global `afk` setting (default `false`): config, `/ysk afk on|off`,
  status/help/reset, and `reset all`.
- While AFK is on, a new note is sent to the main agent as one session prompt
  with the tag, line, explanation and triage instructions. No synthetic note,
  mobile form or waiting marker is created. The line still goes to `seen`;
  `you_should_know_mark_known` moves it to `known`.
- A failed prompt falls back to the existing synthetic note/form path. Notes
  already pending when AFK was enabled are not auto-triaged.
- Proving demo: `node scripts/demo-afk.mjs` -> `RESULT afk ok`.
- Verification: `npm test` (108 tests), every demo, docs check, privacy scan
  and `npm run build:gui`.
- PR: [#18](https://github.com/jdominick05/opencode-you-should-know/pull/18),
  awaiting review.

## Next step

1. Review PR [#18](https://github.com/jdominick05/opencode-you-should-know/pull/18)
   for issue #17, then merge when the head-bound gate passes.

## Decisions not to relitigate

- 0.x presents as "Early access (pre-1.0)"; npm dist-tags stay unchanged and
  nothing is unpublished before 1.0.0.
- The observer is project-allowlisted, not global.
- The desktop note is a GUI `ComposerPill`; other clients use synthetic messages
  and the native app uses server forms.
- Mobile uses the local HTTP API, not the plugin RPC; no form without a push
  device.
- Unknown/free-text form answers mean dismiss.
- Session and form state are per-key; the cross-instance lease is a filesystem
  election because `ctx.storage` has no compare-and-swap.
- `/ysk` registers in every instance; the host keys commands by name; a short
  command lease is the duplicate-handler fallback.
- `observerModel` is global; a failed configured call does not fall back to the
  session model.
- A side call over 90 seconds is counted against `maxChecks` and posts nothing;
  the abort signal is passed where supported.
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
