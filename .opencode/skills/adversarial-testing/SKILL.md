---
name: Adversarial testing
description: Use when writing tests that try to break the parser, transcript builder or scope matcher on purpose. Finds invalid shapes, wrong results and unnamed refusals, then adds a regression test and fixes or refuses the shape.
---

# Try to break it

A normal test confirms a shape the code handles. An adversarial test asks:
**what shape does this component accept and then get wrong?** The output is a
minimised case that fails the oracle, a regression test, and a fix (or a named
refusal with a follow-up issue).

## Components and invariants

- **Parser.** `parseNote` returns `null` for `learn: none`, rejects unparsable
  output, adds sentence punctuation, caps the line at 240 characters and the
  explanation at 4000, accepts inline `tag:`/`explain:`, and never returns an
  empty line.
- **Dedupe.** `noteKey` ignores case, whitespace and trailing sentence
  punctuation; two spellings of one topic must not both appear.
- **Transcript.** `buildTranscript` skips this plugin's synthetic notes, keeps
  the beginning and the most recent work, and never exceeds the character cap.
- **Scope.** `inScope` matches a project and its subdirectories, not a prefix
  sibling; Windows paths compare case-insensitively after normalising slashes;
  `exclude` wins; a missing directory is out of scope when an allowlist exists.

## Boundary shapes

Empty, zero, one, last, overlapping, nested, restored, two paths to the same
topic:

- `learn: none`, `learn: NONE.`, `learn:` with nothing after it
- labels on one line, labels wrapped, a fenced explanation
- 239, 240 and 241 character lines; 3999, 4000 and 4001 character explanations
- quotes, em dashes, ellipses, trailing periods, CRLF
- duplicate topics with different case or punctuation
- transcript with only tool parts, only text, both, or an oversized middle
- scope roots `C:/work/app` vs `C:/work/app2`, subdirectories, `exclude`,
  missing directory, mixed separators and case

## Oracle

- `node --test test/lib.test.mjs` for the pure functions.
- `node scripts/demo.mjs` for the parse -> format -> synthetic -> scope path.
- `node tools/pr-ready.mjs --self-test` and
  `node tools/privacy-scan.mjs --self-test` for the gate and scan.
- A named refusal is valid only when the code path returns the documented
  result; an exception or an empty string is a finding.

## Method

1. Pick one component and one invariant.
2. Construct the boundary case by hand; do not use private data.
3. Minimise it until only the finding remains.
4. Add the regression test so it fails before the fix and passes after.
5. Fix it, or refuse it with a named reason and file a follow-up.
6. Never leave a failing or ignored test.
