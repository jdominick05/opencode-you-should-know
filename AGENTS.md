# AGENTS.md

## Project

`opencode-you-should-know` is an OpenCode plugin: a server part (`index.ts`),
an RPC (`rpc.ts`), a desktop GUI part (`gui/plugin.toml`, `gui/init.ts`,
`gui/model.ts`) and a CLI/TUI part (`tui.tsx`, `tui-model.js`). The pure
parser/scope helpers live in `lib.js`; the pure desktop GUI model lives in
`gui/model.ts`; both are tested with plain Node. The desktop GUI is a
Psychoscript folder plugin targeting GUI contract 1.22: it requires OpenCode
Desktop 2.6.4+. Package release 0.18.0 is the minimum release with the new GUI;
0.17.2 is the last release with the legacy Electron `.cjs` GUI, so older
Desktop users must pin `opencode-you-should-know@0.17.2` and must not update to
0.18.0. There is no dual-host mode; `exports["./gui-experimental"]` points at
`./gui/plugin.toml`.

- Runtime: Node 24+ for tools; OpenCode 2.4.3 provides the server/TUI
  `@opencode/plugin` modules; OpenCode Desktop 2.6.4+ loads the GUI contract
  1.22.
- Tests: `npm test` (285 tests).
- Demos: `node scripts/demo.mjs` -> `RESULT demo ok`;
  `node scripts/demo-background.mjs` -> `RESULT background ok`;
  `node scripts/demo-mobile.mjs` -> `RESULT mobile ok`;
  `node scripts/demo-settings.mjs` -> `RESULT settings ok`;
  `node scripts/demo-afk.mjs` -> `RESULT afk ok`;
  `node scripts/demo-afk-id.mjs` -> `RESULT afk-id ok`;
  `node scripts/demo-note.mjs` -> `RESULT note ok`;
  `node scripts/demo-memory.mjs` -> `RESULT memory ok`;
  `node scripts/demo-tui.mjs` -> `RESULT tui ok`;
  `node scripts/demo-transcript.mjs` -> `RESULT transcript ok`;
  `node scripts/demo-stale.mjs` -> `RESULT stale ok`;
  `node scripts/demo-based-on.mjs` -> `RESULT based-on ok`;
  `node scripts/demo-good-catch.mjs` -> `RESULT good-catch ok`;
  `node scripts/demo-context.mjs` -> `RESULT context ok`;
  `node scripts/demo-gui.mjs` -> `RESULT gui ok`.
- GUI packaging: no build step. `gui/plugin.toml` must keep `version` equal to
  `package.json` and `contract = "1.22"`; `package.json` `files` includes `gui`
  and `exports["./gui-experimental"]` resolves to `./gui/plugin.toml`.
- Docs check: `node tools/docs-check.mjs` (also `--self-test`).
- Privacy: `node tools/privacy-scan.mjs .` and, before visibility changes,
  `node tools/privacy-scan.mjs --refs`.
- License: AGPL-3.0-or-later. Do not add code under another license.

## Local install sync

Run `node tools/sync-local.mjs` to copy the package's published files to the
local OpenCode plugin directory (default
`~/.config/opencode/you-should-know`, overridable with `--dest <dir>` or
`YSK_LOCAL_DIR`). The file set comes from `package.json` `files`, never a
hand-written list: `package.json` is always included, directory entries expand
recursively, and every string `exports` target must be in the copied set (including the `gui/`
directory and the `./gui-experimental` -> `./gui/plugin.toml` target). Every
copied file is verified by SHA-256. Use `--verify` to compare source and
destination without writing, and `--self-test` to prove copy, verify, a deleted
required file and automatic new-file pickup in a temporary destination. The
sync never prunes or deletes destination files, and `tools/` stays out of the
npm `files` list because it is repo tooling.

## Issues, subagents and pull requests

Work is tracked as GitHub issues, one per slice. The orchestrator (the primary
session) creates the issue with a goal, acceptance tests or demo readback,
verification commands and out-of-scope notes, then assigns a `slice-worker`
subagent to the issue number.

A worker owns exactly one issue:

1. Create `<type>/<issue>-<slug>` from `main` (`feat/`, `fix/`, `docs/`,
   `test/`).
2. Implement, add the test or demo that proves it, and run the local checks:
   `npm test`, `node scripts/demo.mjs`, `node scripts/demo-background.mjs`,
   `node scripts/demo-mobile.mjs`, `node scripts/demo-settings.mjs`,
   `node scripts/demo-afk.mjs`, `node scripts/demo-afk-id.mjs`,
   `node scripts/demo-note.mjs`,
   `node scripts/demo-memory.mjs`, `node scripts/demo-tui.mjs`,
   `node scripts/demo-transcript.mjs`, `node scripts/demo-stale.mjs`,
   `node scripts/demo-based-on.mjs`, `node scripts/demo-good-catch.mjs`,
   `node scripts/demo-context.mjs`, `node scripts/demo-gui.mjs`,
   `node tools/docs-check.mjs`, `node tools/sync-local.mjs --self-test`,
   and `node tools/privacy-scan.mjs .`.
3. Open a PR with `Closes #N` (plain text), the evidence lines, and the
   verification. Request a review from a second read-only agent or the owner.
4. Report back (“PR up, review requested”) and stop. The orchestrator
   re-engages the worker when the review lands. The worker fixes every finding
   with a test, resolves the thread, pushes, and requests a new review.
5. When the review is clean and `node tools/pr-ready.mjs <n> --wait 1800`
   prints `RESULT PASS`, squash-merge with
   `gh pr merge --squash --delete-branch`. If the owner reserves the merge,
   report `RESULT PASS` and the head SHA, then stop.

The orchestrator creates issues, spawns one worker per issue, checks that
branches do not collide on hot files, and does not implement the slice itself.
A worker never spawns another worker, never touches another PR, and never
pushes to `main`.

One PR is one issue. The branch name says what it is; the PR description states
the verification commands and results; `HANDOFF.md` records the issue, branch
and PR until it merges.

## Review contract

There is no Codex bot in this repository. A review is a PR comment containing:

```text
<!-- agent-review:v1 -->
Reviewed commit: <full head SHA>
RESULT: PASS
Findings: none
```

`RESULT: FAIL` or a `Reviewed commit:` that is not the current head is a
failure. A native `APPROVED` review whose commit is the head is also accepted.
The gate never writes the marker; the reviewer or owner does.

## PR readiness and evidence

`tools/pr-ready.mjs` is the merge gate for the current head commit:

```text
node tools/pr-ready.mjs <n> --metadata     # base, evidence, size, close, text
node tools/pr-ready.mjs <n> --wait 1800    # also ci, review, threads
```

`RESULT PASS` is the only merge signal; a review that names an older commit is
not a pass. The gate binds the review to the head SHA, requires every required
check on that SHA, and counts unresolved review threads.

A PR that changes source must put a `Demo:` line in the body with a command and
the observed result; a `Coverage:` line only when the project measures one.
Where a change can be exercised end to end, the proof is a demo with an
observed result, not a unit test alone. Every new end-to-end demo is added to
CI in the same PR. A PR that adds more lines than it removes needs non-empty
`Reuses:` and `Removes:` lines; `Reuses: nothing existing` must name the terms
and paths searched.

## Release docs pass

Every release runs a docs pass before publishing:

- choose the bump by the versioning rule: a feature is `0.x.0`, a fix or
  docs-only release is `0.x.y` (the last number), and a major is `x.0.0`;
  never ship a feature in a patch release;
- ship one minor release per feature slice and one patch release per fix/bug
  slice; a grouped feature slice (for example #69–#72 -> #80) counts as one
  feature release. Do not bundle multiple features or multiple fixes into one
  release;
- bump `package.json` and `package-lock.json`;
- update the README npm badge cache-buster to `&v=<version>`;
- update `HANDOFF.md` (current version, what is live on npm, next step);
- update any docs that name the current version;
- run `node tools/docs-check.mjs` and require `RESULT PASS`.

The docs check binds the README badge and the HANDOFF version line to
`package.json`, so a missed cache-buster or stale handoff fails CI.

## Adversarial tests

For each major component, an issue whose goal is to break it. For this project
the boundaries are in the parser (`learn: none`, inline labels, fenced code,
240-character lines, 4000-character explanations, dedupe case and punctuation),
the transcript builder (oversized input, non-text parts, tool inputs) and the
scope matcher (prefix collisions, case and slashes, `exclude` wins, missing
directory). A case must pass the oracle or be refused with a named reason; a
panic, a wrong result or an unnamed refusal is a finding. Minimise it, add a
regression test, then fix it or refuse it with a follow-up issue. Never leave a
failing or ignored test.

## Before compaction

Write `HANDOFF.md` before the context window is compacted, and at every
checkpoint. Keep it a short snapshot, not a log: branch and commit, what landed
with the proving commit, the exact next step, decisions not to relitigate,
known gaps, and the verification commands.

## Safety

- Never put a token, key, session id or machine path in a command, issue, PR,
  commit message or source file. Use environment variables and repository
  secrets.
- The observer is allowlisted to the owner's configured project(s) for now. Do
  not widen it without the owner's explicit instruction.
- The desktop GUI is loaded from source in `gui/` (`plugin.toml`, `init.ts`,
  `model.ts`). Never reintroduce the legacy Electron `.cjs` bundle, `gui.tsx`,
  `vite.config.ts`, or a GUI build step. Keep `gui/plugin.toml` `version` equal
  to `package.json` and `contract = "1.22"`; the 0.18.0 release docs pass bumps
  both `package.json` and `gui/plugin.toml`.
- Do not publish to npm from a PR; publishing is a release action with its own
  credentials.
