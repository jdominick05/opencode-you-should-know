# Contributing

Read [AGENTS.md](AGENTS.md) first. Work is one issue per slice and one PR per
issue; do not push to `main`.

## Before opening a PR

```text
npm test
node scripts/demo.mjs
npm run build:gui
node tools/privacy-scan.mjs .
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
```

Open the PR with a plain `Closes #N`, a `Demo:` line with the command and the
observed result, and `Reuses:`/`Removes:` when the diff is net-additive. Request
a review on the head; the reviewer posts the `agent-review:v1` marker. Merge
only when `node tools/pr-ready.mjs <n> --wait 1800` prints `RESULT PASS`.

## Scope of a slice

Keep one issue, one branch, one PR. Do not widen the observer allowlist, add
credentials, or publish to npm from a PR. The GUI bundle
`dist/gui-experimental.cjs` is generated; rebuild and commit it with `gui.tsx`.
