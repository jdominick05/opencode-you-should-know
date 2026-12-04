# HANDOFF

## State

- This is the fresh initial commit. The repository history starts here; there
  is no earlier history to preserve.
- Package version: `0.1.2`.
- The README and docs contain no third-party implementation references.
- `main` is unprotected until `rulesets/main.json` is applied after the initial
  push.
- The npm package `opencode-you-should-know` still has `0.1.0`, `0.1.1` and the
  `0.0.0-stage` placeholder published with the older docs. Publish `0.1.2`,
  then unpublish the old versions with npm 2FA.
- The npm trusted publisher must be re-added or updated for this recreated
  repository before the `0.1.2` publish.
- Observer scope: allowlisted to the owner's configured project(s), with
  `maxTranscriptChars: 20000` and `maxChecks: 10`.

## What landed

- Server plugin, RPC, desktop GUI part and prebuilt GUI bundle.
- Scope allowlist and `exclude`; parser/scope/observer tests (26).
- User-facing README, configuration/cost/how-it-works/troubleshooting docs,
  illustration and cost calculator.
- Head-bound gate, privacy scan, CI checks, ruleset, templates, worker and
  skills.
- Background checks and the `You should know · checking…` pill; the idle hook
  does not hold the session open.

## Next step

1. Apply `rulesets/main.json` and recreate the labels: `slice`, `adversarial`,
   `refactor`, `dependencies`.
2. Re-add the trusted publisher for `jdominick05/opencode-you-should-know`,
   `publish.yml`, allowing `npm publish`.
3. Publish `0.1.2` through the OIDC `Publish` workflow and verify provenance.
4. Unpublish `0.1.0`, `0.1.1` and `0.0.0-stage` with npm 2FA, leaving `0.1.2`.
5. Create the first feature slice as its own issue; the orchestrator does not
   implement it.

## Decisions not to relitigate

- The observer is project-allowlisted, not global.
- The pretty note is a desktop GUI `ComposerPill`; other clients fall back to
  the host's synthetic-message card.
- The GUI bundle is committed; rebuild it when `gui.tsx` changes.
- License is AGPL-3.0-or-later.
- Releases use npm trusted publishing; no token is stored in CI.
- Cost examples use a generic premium-model row, not third-party product names.

## Verification

```text
npm test
node scripts/demo.mjs
node scripts/demo-background.mjs
npm run build:gui
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
node tools/privacy-scan.mjs .
```

## Known gaps

- The mobile card layout is host-controlled and cannot be styled by the plugin.
- The old npm versions must be unpublished with the owner's 2FA.
- The recreated repository needs its ruleset, labels and trusted publisher
  connection re-applied.
