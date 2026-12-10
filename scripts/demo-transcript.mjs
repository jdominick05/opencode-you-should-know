// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Deterministic transcript-fidelity demo (#80). It proves the pieces of
// the grouped slice without a live observer session: a tail of recent tool
// outputs, the recent-vs-old tool input budgets with omission markers, the
// per-message cap, secret redaction in tool inputs/outputs, and the side
// prompt's truncated-input / handled-caveat guidance.

import assert from "node:assert/strict"
import { SIDE_OBSERVER_PROMPT } from "../index.ts"
import { buildTranscript } from "../lib.js"

console.log("transcript fidelity readback")

// 1. Recent tool output tail, in interleaved position.
const interleaved = buildTranscript([
  {
    type: "assistant",
    content: [
      { type: "text", text: "Running the gate." },
      {
        type: "tool",
        tool: "bash",
        state: {
          input: { command: "npm test" },
          output: `${"noise ".repeat(120)}RESULT PASS exit 0`,
        },
      },
      { type: "text", text: "Gate is green." },
    ],
  },
])
assert.match(interleaved, /\[tool bash output, tail\] \[\.\.\. \d+ chars omitted\] /)
assert.match(interleaved, /RESULT PASS exit 0/)
assert.ok(
  interleaved.indexOf("[tool bash output, tail]") < interleaved.indexOf("Gate is green."),
  "the output tail stays with its tool call",
)
console.log("output tail: [tool bash output, tail] ... RESULT PASS exit 0")

// 2. Recent vs old tool input budgets, always with an omission marker.
const brief = (label) => `${label} ${"x".repeat(500)} BRIEF-END ${"y".repeat(500)}`
const calls = Array.from({ length: 6 }, (_, index) => ({
  type: "assistant",
  content: [{ type: "tool", tool: "task", state: { input: { brief: brief(`BRIEF-${index}`) } } }],
}))
const budgets = buildTranscript([
  ...calls,
  { type: "assistant", content: [{ type: "text", text: "done" }] },
])
const oldLine = budgets.split("\n").find((line) => line.includes("BRIEF-0"))
assert.ok(oldLine)
assert.doesNotMatch(oldLine, /BRIEF-END/)
assert.match(oldLine, /\[\.\.\. \d+ chars omitted\]/)
assert.match(budgets, /BRIEF-5 x+ BRIEF-END/)
console.log("input budgets: oldest call truncated at 400 [... N chars omitted]; last five show BRIEF-END")

// 3. Per-message cap before the global cut: head and tail survive, middle goes.
const body = `${"H".repeat(100)} HEAD-TOKEN ${"x".repeat(2400)} MIDDLE-TOKEN ${"y".repeat(1000)} TAIL-TOKEN`
const capped = buildTranscript([
  { type: "user", text: body },
  { type: "assistant", content: [{ type: "text", text: "noted" }] },
])
assert.match(capped, /HEAD-TOKEN/)
assert.match(capped, /TAIL-TOKEN/)
assert.doesNotMatch(capped, /MIDDLE-TOKEN/)
assert.match(capped, /\[\.\.\. \d+ chars omitted\]/)
console.log("message cap: HEAD-TOKEN and TAIL-TOKEN kept, MIDDLE-TOKEN omitted [... N chars omitted]")

// 4. The newest message keeps a larger head.
const newestBody = `${"x".repeat(1680)}NEWEST-HEAD-TOKEN${"y".repeat(380)}NEWEST-MIDDLE-TOKEN${"z".repeat(1404)}`
const newest = buildTranscript([{ type: "user", text: newestBody }])
assert.match(newest, /NEWEST-HEAD-TOKEN/)
assert.doesNotMatch(newest, /NEWEST-MIDDLE-TOKEN/)
console.log("newest message cap: NEWEST-HEAD-TOKEN kept past the regular 1200-char head")

// 5. Secret-looking values in a recent tool input and output are redacted
// before truncation/tail extraction, so the secret never reaches the tail.
const secret = `sk-${"a".repeat(24)}`
const redactedTranscript = buildTranscript([
  {
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "bash",
        state: {
          input: { command: `deploy --token ${secret}` },
          output: `${"log ".repeat(140)}API_KEY=${secret} RESULT ok`,
        },
      },
    ],
  },
])
assert.equal(redactedTranscript.includes(secret), false, "the secret must not appear")
assert.match(redactedTranscript, /\[redacted\]/)
assert.match(redactedTranscript, /\[\.\.\. \d+ chars omitted\]/)
for (const line of redactedTranscript.split("\n")) {
  const at = line.indexOf("[redacted]")
  if (at >= 0) console.log(`redacted transcript line: ...${line.slice(Math.max(0, at - 60), at + 40)}`)
}
console.log("secret redaction: tool input and output tail show [redacted], secret absent")

// 6. Side prompt guidance.
assert.match(
  SIDE_OBSERVER_PROMPT,
  /A truncated tool input may contain exactly the step you think is missing/,
)
assert.match(
  SIDE_OBSERVER_PROMPT,
  /never claim work was skipped, not done, or forgotten from a truncated tool input alone/,
)
assert.match(
  SIDE_OBSERVER_PROMPT,
  /Do not raise a risk, gap, or caveat that the assistant has already explicitly stated, or planned to handle/,
)
assert.match(SIDE_OBSERVER_PROMPT, /shows the plan was dropped, contradicted, or forgotten/)
assert.match(SIDE_OBSERVER_PROMPT, /quote the assistant line/)
console.log("side prompt: truncated inputs and handled caveats guidance present")

console.log("RESULT transcript ok")
