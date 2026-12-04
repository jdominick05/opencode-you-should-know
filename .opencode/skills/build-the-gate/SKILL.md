---
name: Build the gate
description: Use when changing the head-bound PR gate or the privacy scan. Specifies the interface, the seven self-test cases and the no-value-output rule that must hold before the gate is trusted.
---

# Build the gate

`tools/pr-ready.mjs` answers “is this pull request ready to merge?” for the
**current head commit**. `tools/privacy.mjs` holds the shared patterns;
`tools/privacy-scan.mjs` is the tree/ref scanner. This file is the contract.

## Interface

```text
node tools/pr-ready.mjs <pr> [--wait SECONDS] [--metadata] [-R OWNER/REPO] [--self-test]
node tools/privacy-scan.mjs [DIR] [--refs] [--digest TERM] [--self-test]
```

- `--metadata` runs only the text checks (`base`, `evidence`, `size`, `close`,
  `text`), so CI can run it before a review exists.
- `--wait` polls only while `ci` or `review` is pending, every 30 seconds, never
  past the bound and never after a failure.
- The gate reads GitHub; it never writes, comments or merges.
- Output is one `PASS`/`FAIL`/`WARN` line per check, then a single
  `RESULT PASS` or `RESULT FAIL <check>: <reason>`. Exit 0 pass, 1 fail,
  2 tool/configuration error.

## A pass means all of these

1. **Base.** The PR targets `main`, is open, is not a draft, and has no merge
   conflict.
2. **CI on the head.** Every required check (`test`, `pr-metadata`, `privacy`)
   has completed successfully on the head SHA. A missing check is a failure.
3. **Review on the head.** The latest `agent-review:v1` comment names the head
   SHA and says `RESULT: PASS`; a native approval whose commit is the head is
   also accepted. An older commit, a missing review or `RESULT: FAIL` fails.
4. **Threads.** Zero unresolved review threads, including outdated ones.
5. **Evidence.** A non-empty `Demo: <command> -> <observed result>`. When
   additions exceed deletions, non-empty `Reuses:` and `Removes:`. A bare
   `Reuses: nothing existing` fails unless it names search terms and paths.
6. **Close.** `Closes #N` appears as plain text, not in backticks.
7. **Text.** No machine path, session id, secret or private term in the title,
   body or commit headlines.

## Self-test

The gate is not done until `--self-test` reproduces every case below, without
network access or private data:

| Case | Expected result |
|---|---|
| Clean PR, review on head, checks green, threads resolved | `RESULT PASS` |
| Review names an older commit | `RESULT FAIL review: reviewed commit <old>, head is <new>` |
| One unresolved review thread | `RESULT FAIL threads: 1 unresolved` |
| Missing `Demo:` | `RESULT FAIL evidence: missing Demo` |
| Net-additive with no `Reuses:`/`Removes:` | `RESULT FAIL size: missing Reuses/Removes` |
| Backticked `Closes #N` | `RESULT FAIL close: Closes #N must be plain text` |
| Required check missing on the head | `RESULT FAIL ci: missing <check>` |

## Privacy scan

- Categories: secret, machine path, agent session, private term.
- Output `path:line category`; never print the matched value.
- Exit 0 clean, 1 hit, 2 tool error.
- Scan the tree on every PR; scan the tree and every remote ref before a public
  visibility change.
- Self-test: a clean fixture passes; a fixture with a fake secret, machine
  path, session id and private term fails once per category, and the output
  never contains the matched values.

## CI

- `pr-metadata` runs `node tools/pr-ready.mjs <n> --metadata` on every pull
  request.
- `privacy` runs `node tools/privacy-scan.mjs .` on every PR and `main`.
- `test` runs both self-tests.
