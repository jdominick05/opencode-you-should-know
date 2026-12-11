// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Deterministic observer-context demo (#121, grouping #119 and #120). It
// proves the pieces without a live observer session or model call: a
// person-input tool's answer stays in the transcript as
// `[person answered] ...` after 10 more tool calls while a normal older
// tool output is still omitted, namespaced person-input tool names are
// detected, a machine tool such as `check_permission` is not mistaken for a
// person answer (#123) and follows the normal recency rules, a two-repository
// fixture keeps which SHA belongs to which
// repository, and the side prompt carries both the person-decision
// authority block and the repository-revision guidance. The live
// observer's wording on any given night is a model outcome and is not
// claimed here; the prompt guidance is prompt-only (no extracted
// repo@sha table), as documented in docs/how-it-works.md.

import assert from "node:assert/strict"
import { SIDE_OBSERVER_PROMPT } from "../index.ts"
import { buildTranscript, isPersonInputTool } from "../lib.js"

console.log("observer context fidelity readback")

// 1. Person-input detection, including namespaced variants. Machine-shaped
//    names that merely contain a person-input token (#123) are not.
for (const name of ["question", "opencode.question", "mcp:ask-user", "permission_request", "askUser"]) {
  assert.equal(isPersonInputTool(name), true, `${name} is a person-input tool`)
}
for (const name of [
  "bash",
  "task",
  "inform",
  "check_permission",
  "get_approval_status",
  "permission_check",
  "check_ask",
  "questions",
  "confirmed",
  "",
]) {
  assert.equal(isPersonInputTool(name), false, `${name} is not a person-input tool`)
}
console.log(
  "isPersonInputTool: question and namespaced variants detected; bash/task/inform and machine check_permission variants are not",
)

// 2. A person answer outlives the recent-tool window; an old normal tool
//    output of the same age does not.
const calls = [
  {
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "question",
        state: {
          input: { questions: [{ header: "Proceed?", question: "Run round 3?" }] },
          output: '{"answers":[{"header":"Proceed?","answer":"Yes, round 3 (Recommended)"}]}',
        },
      },
      {
        type: "tool",
        tool: "check_permission",
        state: { input: { path: "src" }, output: "OLD-MACHINE-PERMISSION-OUTPUT" },
      },
      {
        type: "tool",
        tool: "bash",
        state: { input: { command: "step 0" }, output: "OLD-NORMAL-OUTPUT" },
      },
    ],
  },
  ...Array.from({ length: 9 }, (_, index) => ({
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "bash",
        state: { input: { command: `step ${index + 1}` }, output: `output ${index + 1}` },
      },
    ],
  })),
]
const durable = buildTranscript(calls)
const answerLine = durable.split("\n").find((line) => line.startsWith("[person answered]"))
assert.ok(answerLine, "the person answer is rendered")
assert.match(answerLine, /Yes, round 3 \(Recommended\)/)
assert.doesNotMatch(durable, /OLD-NORMAL-OUTPUT/)
assert.match(durable, /\[tool bash output, tail\] output 9/)
console.log(`person answer after 10 more tool calls: ${answerLine}`)
console.log("old normal tool output: omitted (OLD-NORMAL-OUTPUT absent)")

// 2b. The false-positive machine tool (#123): an old `check_permission`
//     output is not a person answer — it is omitted like any older normal
//     output — and the only `[person answered]` line is the real question
//     answer above. Shown again inside the recent window, the same machine
//     tool gets its normal `[tool ... output, tail]` line, still never
//     `[person answered]`.
assert.doesNotMatch(durable, /OLD-MACHINE-PERMISSION-OUTPUT/)
assert.equal(
  durable.split("\n").filter((line) => line.startsWith("[person answered]")).length,
  1,
  "only the real question answer is rendered as a person answer",
)
console.log("old check_permission output: omitted, not rendered as [person answered]")
const recentMachine = buildTranscript([
  {
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "check_permission",
        state: { input: { path: "src" }, output: "RECENT-MACHINE-PERMISSION-OUTPUT" },
      },
    ],
  },
])
assert.doesNotMatch(recentMachine, /\[person answered\]/)
assert.match(recentMachine, /\[tool check_permission output, tail\] RECENT-MACHINE-PERMISSION-OUTPUT/)
console.log("recent check_permission output: normal tool tail, not [person answered]")

// 3. Two-repository fixture: the consumer pin and the dependency main
//    move independently, and the transcript keeps the owner beside each SHA.
const consumerSha = "a".repeat(40)
const dependencySha = "b".repeat(40)
const repos = buildTranscript([
  {
    type: "assistant",
    content: [
      {
        type: "text",
        text: `The consumer gate ran at base consumer@${consumerSha}, which pins the dependency at that revision. The dependency main has since moved to dependency@${dependencySha}, independently of the consumer. The A/B sides both ran at the same pinned dependency revision; only the slice change differs.`,
      },
      {
        type: "tool",
        tool: "bash",
        state: {
          input: { command: `git -C consumer rev-parse HEAD # consumer@${consumerSha}` },
          output: consumerSha,
        },
      },
      {
        type: "tool",
        tool: "bash",
        state: {
          input: { command: `git -C dependency rev-parse main # dependency@${dependencySha}` },
          output: dependencySha,
        },
      },
    ],
  },
])
assert.ok(repos.includes(`consumer@${consumerSha}`), "the consumer pin SHA keeps its repository")
assert.ok(repos.includes(`dependency@${dependencySha}`), "the dependency main SHA keeps its repository")
for (const line of repos.split("\n")) {
  if (line.includes("consumer@") || line.includes("dependency@")) {
    console.log(`repo fixture line: ${line.slice(0, 160)}`)
  }
}
console.log("repo fixture: consumer pin and dependency main each keep their repository and SHA")

// 4. Side-prompt guidance: person decisions and repository revisions.
assert.match(SIDE_OBSERVER_PROMPT, /Person decisions:/)
assert.match(SIDE_OBSERVER_PROMPT, /\[person answered\].*authoritative decisions by the person/)
assert.match(SIDE_OBSERVER_PROMPT, /Never claim the person did not decide, approve, or answer something/)
assert.match(SIDE_OBSERVER_PROMPT, /do not contradict a recorded decision/)
assert.match(SIDE_OBSERVER_PROMPT, /Repository revisions and stale evidence:/)
assert.match(
  SIDE_OBSERVER_PROMPT,
  /verify both SHAs are from the same repository and the same line of history/,
)
assert.match(SIDE_OBSERVER_PROMPT, /pinned dependency revision is what its build uses/)
assert.match(SIDE_OBSERVER_PROMPT, /`main` moving does not invalidate the consumer's gate or build/)
assert.match(
  SIDE_OBSERVER_PROMPT,
  /A\/B comparison is stale only if its two sides differ by more than the change under test/,
)
assert.match(
  SIDE_OBSERVER_PROMPT,
  /absolute number measured at another revision is not, by itself, evidence/,
)
console.log("side prompt: person-decision authority and repository-revision guidance present")

console.log("RESULT context ok")
