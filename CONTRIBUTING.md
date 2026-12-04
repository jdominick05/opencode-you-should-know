# Contributing

Read [AGENTS.md](AGENTS.md) first. Work is one issue per slice and one PR per
issue; do not push to `main`.

## Before opening a PR

```text
npm test
node scripts/demo.mjs
node scripts/demo-background.mjs
node scripts/demo-mobile.mjs
node tools/docs-check.mjs
npm run build:gui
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
3. Update the local, git-ignored `HANDOFF.md`: current version, what is live on
   npm, next step.
4. Update any docs that name the current version.
5. Run `node tools/docs-check.mjs` and require `RESULT PASS`. A missing local
   handoff is skipped in CI; the README badge check is always required.
6. Publish through the release workflow; do not publish from a PR.

`HANDOFF.md` is local-only and git-ignored. Keep it current on disk; do not add
it back to the index or the package.

## Scope of a slice

Keep one issue, one branch, one PR. Do not widen the observer allowlist, add
credentials, or publish to npm from a PR. The GUI bundle
`dist/gui-experimental.cjs` is generated; rebuild and commit it with `gui.tsx`.
