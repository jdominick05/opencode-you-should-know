# Development

Everything needed to test and maintain the plugin lives in this repository;
there is no GUI build step. Read [AGENTS.md](../AGENTS.md) and
[CONTRIBUTING.md](../CONTRIBUTING.md) first; [HANDOFF.md](../HANDOFF.md) tracks
the current release state.

## Project layout

| Part | Files | Notes |
|---|---|---|
| Server | `index.ts`, `lib.js`, `lease.js` | Hooks, scope, cadence, side call, parsing, storage, tools and shared lease helpers. |
| RPC | `rpc.ts` | `status`, `dismiss`, `markKnown` and `presence` bridge for the desktop GUI and CLI/TUI. |
| Desktop GUI | `gui/plugin.toml`, `gui/init.ts`, `gui/model.ts` | Psychoscript folder plugin loaded directly by OpenCode Desktop 2.6.4+ (GUI contract 1.22); no build step and no legacy `.cjs` bundle. |
| CLI/TUI | `tui.tsx`, `tui-model.js` | Terminal status line, `/ysk-panel` note panel, actions and presence. |
| Mobile bridge | `mobile.js` | Service discovery, push-device check and server forms. |
| Settings | `settings.js` | Config validation, `/ysk` parsing and persisted overrides. |
| Tests | `test/*.test.mjs` | 290 plain Node tests. |
| Demos and tools | `scripts/`, `tools/` | Deterministic demos and repository tooling; `tools/` is not published. |

The desktop GUI is loaded from source in `gui/`; keep `gui/plugin.toml`
`version` equal to `package.json` and `contract = "1.22"`, and keep
`exports["./gui-experimental"]` pointing at `./gui/plugin.toml`.

## Verification commands

From the repository root (Node 24+):

```bash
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
node tools/privacy-scan.mjs .
node scripts/cost-estimate.mjs
node tools/pr-ready.mjs --self-test
```

Each demo prints a `RESULT <name> ok` line. `node tools/docs-check.mjs` checks
the README npm badge cache-buster and early-access marker against
`package.json` and the `Package version` line in [HANDOFF.md](../HANDOFF.md).
`node tools/sync-local.mjs` copies the package's published `files` to the local
plugin directory and verifies every file by SHA-256; `--self-test` proves the
copy, verify and new-file behavior in a temporary destination. See
[AGENTS.md](../AGENTS.md) for the full contributor and release checklist,
including the release docs pass.

## Local install sync

```bash
node tools/sync-local.mjs
node tools/sync-local.mjs --verify
```

The default destination is `~/.config/opencode/you-should-know` (override with
`--dest <dir>` or `YSK_LOCAL_DIR`). The sync never prunes or deletes
destination files.

## Documentation changes

Update the task guides under [`docs/`](README.md) and the
[README](../README.md) together when behavior or configuration changes. Run
`node tools/docs-check.mjs` and `node tools/privacy-scan.mjs .` before opening a
PR. No release is published from a PR; releases follow the checklist in
[CONTRIBUTING.md](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md).
