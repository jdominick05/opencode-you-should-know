# Contributing

Read [AGENTS.md](AGENTS.md) first. Work is one issue per slice and one PR per
issue; do not push to `main`.

## Issues and pull requests

- **Bug reports** with a minimal reproduction are welcome. Include the OpenCode
  and plugin versions, the relevant config with secrets removed, and the
  smallest session or input that shows the problem.
- **Feature requests** are deferred to 1.0.0. The tracker is for internal
  slices for now; a feature request may be closed with that note.
- **Pull requests** should reference an issue (`Closes #N`) and keep one issue
  per branch and PR.

## Versioning

While the package is pre-1.0:

- a feature release bumps the minor: `0.4.0` -> `0.5.0`;
- a fix or docs-only release bumps the patch (the last number): `0.4.0` -> `0.4.1`;
- a major release is `1.0.0` and later `x.0.0`.

Do not ship a feature in a patch release. The release docs pass picks the bump
before editing the version, badge and handoff.

## Before opening a PR

```text
npm test
node scripts/demo.mjs
node scripts/demo-background.mjs
node scripts/demo-mobile.mjs
node scripts/demo-gui.mjs
node tools/docs-check.mjs
node tools/privacy-scan.mjs .
node tools/pr-ready.mjs --self-test
node tools/docs-check.mjs --self-test
node tools/privacy-scan.mjs --self-test
```

Open the PR with a plain `Closes #N`, a `Demo:` line with the command and the
observed result, and `Reuses:`/`Removes:` when the diff is net-additive. Request
a review on the head; the reviewer posts the `agent-review:v1` marker. Merge
only when `node tools/pr-ready.mjs <n> --wait 1800` prints `RESULT PASS`.

## Release checklist

Every release needs a docs pass:

1. Bump `package.json` and `package-lock.json`.
2. Update the README npm badge cache-buster to `&v=<version>`.
3. Update `HANDOFF.md`: current version, what is live on npm, next step.
4. Update any docs that name the current version.
5. Run `node tools/docs-check.mjs` and require `RESULT PASS`.
6. Publish through the release workflow; do not publish from a PR.

## Scope of a slice

Keep one issue, one branch, one PR. Do not widen the observer allowlist, add
credentials, or publish to npm from a PR. The desktop GUI is source-loaded from
`gui/` (`plugin.toml`, `init.ts`, `model.ts`); there is no GUI build step and
the legacy Electron `.cjs` bundle is gone.
