# HANDOFF

## State

- Package version: `0.4.0`.
- `0.4.0` is live on npm and `latest`; the published artifact's SLSA provenance
  is verified. The OIDC trusted publisher for
  `jdominick05/opencode-you-should-know` is active.
- The pre-scrub versions are gone: `0.0.0-stage`, `0.1.0` and `0.1.1` were
  unpublished. The registry has `0.1.2`, `0.1.3`, `0.1.4` and `0.4.0`.
- `main` is protected; no direct pushes. Issues and PRs are the workflow.

## What landed (0.4.0)

- Server observer, desktop pill/card and prebuilt GUI bundle; project allowlist
  and `exclude`; 108 tests.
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
- AFK mode: global `afk` toggle (`/ysk afk on|off`). While on, a new note is sent
  to the main agent as one session prompt with the tag, line, explanation and
  triage instructions: call `you_should_know_mark_known` if already known, act
  if valid and actionable, or say it is noise. No inbox note, `waiting` marker
  or mobile form is created; a failed prompt falls back to the normal path.
  Existing pending notes are not auto-triaged. AFK adds one main-agent turn per
  note and can make changes unattended.
- Early-access docs: README status and the "Not available until 1.0.0" list,
  plus the release docs gate (badge cache-buster and handoff version).

## In flight (issue #21)

- Branch `fix/21-form-ux` from `74b7dd9`. The desktop GUI sends a `presence`
  heartbeat for the mounted session; the server stores the last desktop
  activity in shared plugin storage, skips or cancels the duplicate mobile form
  from any instance, and marks a desktop cancellation in shared storage so the
  creating instance keeps the inbox note. A failed or unavailable host DELETE
  keeps the form record for the next heartbeat and treats 404/410 as already
  gone. This includes a form created while a desktop heartbeat arrives: it is
  tracked first, then cancelled or retried. A buffered phone answer or cancel,
  or an already-answered host form, wins over desktop suppression. A definitive
  rejection also clears the desktop marker, so a phone cancel still settles the
  inbox. A custom form answer is forwarded to the agent with the note instead of
  being dismissed. Tests: 122.
- PR: [#24](https://github.com/jdominick05/opencode-you-should-know/pull/24),
  awaiting review.

## Next step

1. 1.0.0: set the release criteria and flip the docs-check early-access marker
   to stable wording.
2. Keep the release docs pass for every release.

## Decisions not to relitigate

- 0.x presents as "Early access (pre-1.0)"; npm dist-tags stay unchanged. The
  pre-scrub versions `0.0.0-stage`, `0.1.0` and `0.1.1` were removed; only clean
  versions remain.
- Versioning is feature-driven while pre-1.0: a feature bumps the minor
  (`0.4.0` -> `0.5.0`), a fix or docs-only release bumps the patch
  (`0.4.x`), and a major release is `x.0.0`. Do not ship a feature in a patch.
  The `0.1.x` history predates this rule.
- The observer is project-allowlisted, not global.
- The desktop note is a GUI `ComposerPill`; other clients use synthetic messages
  and the native app uses server forms.
- Mobile uses the local HTTP API, not the plugin RPC; no form without a push
  device.
- The desktop GUI is the preferred surface: its presence heartbeat suppresses
  the duplicate mobile form, and a desktop mount cancels an existing form but
  keeps the inbox note. Presence is per session, held in shared plugin storage
  so every loaded instance sees it, and lasts about 90 seconds. A desktop
  cancellation also writes a short-lived form marker, so the instance that
  receives `form.cancelled` does not mistake it for a phone-side dismiss. A
  failed desktop DELETE keeps the form record for the next heartbeat; 404/410
  means the host form is already gone and the record is removed.
- Exact form answers `ask`, `know` and `dismiss` keep their meaning. Any other
  non-empty string is the person's custom answer and goes to the agent as an
  `ask` instruction; an empty answer dismisses.
- Session and form state are per-key; the cross-instance lease is a filesystem
  election because `ctx.storage` has no compare-and-swap.
- `/ysk` registers in every instance; the host keys commands by name; a short
  command lease is the duplicate-handler fallback.
- `observerModel` is global; a failed configured call does not fall back to the
  session model.
- A side call over 90 seconds is counted against `maxChecks` and posts nothing;
  the abort signal is passed where supported.
- AFK is a global manual toggle for new notes only. The main agent triages with
  its own model, context and tools; `observerModel` still only affects the side
  call. A prompt failure falls back to the inbox note/form. AFK can make changes
  while the person is away, so it is opt-in and documented.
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
