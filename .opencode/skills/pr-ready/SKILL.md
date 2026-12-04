---
name: PR ready
description: Use before calling a pull request ready or merging it, after every push, and instead of polling CI or the reviewer by hand. Binds CI and the review verdict to the head commit and checks unresolved threads.
---

# Is this pull request ready?

A pull request is ready when `node tools/pr-ready.mjs N --wait 1800` prints
`RESULT PASS` for its **current head commit**. The script only reads GitHub; it
changes and posts nothing.

## Steps

1. Before the first push, run the local checks:

   ```text
   npm test
   node scripts/demo.mjs
   npm run build:gui
   node tools/privacy-scan.mjs .
   node tools/pr-ready.mjs --self-test
   node tools/privacy-scan.mjs --self-test
   ```

2. Open the PR with a plain `Closes #N`, the evidence lines and the
   verification results.
3. After opening the PR and after every push, run:

   ```text
   node tools/pr-ready.mjs N
   ```

4. Clear each `FAIL` line, then run it again.

   | Line | Meaning | Next |
   |---|---|---|
   | `ci` | a required check failed on the head | read the failing job, fix, push |
   | `review: no review on <sha>` | no head-bound review | request a review |
   | `review: last reviewed commit X, head is Y` | the reviewer saw an older commit | request a review for the head |
   | `review: findings open` | a finding stands on the head | fix it or answer in its thread, then request again |
   | `threads: N unresolved` | the ruleset refuses the merge | reply with the fixing commit or the reason, then resolve |
   | `evidence` | no `Demo:` | add the readback and the command |
   | `size` | net-additive without `Reuses:`/`Removes:` | say what it extends and what it removed |
   | `text` | a machine path, session id, secret or private term | reword it |
   | `base` | wrong target, draft, or conflict | fix the target or rebase |

5. Wait with a bound:

   ```text
   node tools/pr-ready.mjs N --wait 1800
   ```

   It returns as soon as nothing is pending, on the first failure, or at the
   bound. Done when it prints `RESULT PASS`.

6. Merge only on `RESULT PASS`; the merge is the worker's or the maintainer's,
   never the script's.

## Review contract

Post a PR comment with the exact head SHA:

```text
<!-- agent-review:v1 -->
Reviewed commit: <full head SHA>
RESULT: PASS
Findings: none
```

`RESULT: FAIL` or an older `Reviewed commit:` fails the gate. A native
`APPROVED` review on the head is also accepted.
