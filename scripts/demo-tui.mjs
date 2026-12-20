// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Deterministic CLI/TUI model demo. It does not open a terminal: the manual
// PTY readback proves the panel rendering, while this proves the status map,
// note view, delivery order and feedback semantics the panel uses.

import assert from "node:assert/strict"
import {
  TUI_ACTIONS,
  actionEffect,
  notePrompt,
  noteView,
  runAction,
  statusView,
} from "../tui-model.js"

const BASE = { enabled: true, eligible: true, failures: 0, skips: 0 }
const NOTE = {
  tag: "Heads up",
  line: "The only backup restore is known-failed and has never been verified.",
  explanation:
    "**Deletion runbook blocked**\nThe main agent refused to write the deletion runbook.\n\n- Treat Friday as blocked.\n- Verify a restore first.",
}

const states = [
  ["watching", BASE],
  ["watching-afk", { ...BASE, afk: true }],
  ["checking", { ...BASE, checking: true }],
  ["check-failed", { ...BASE, failures: 1 }],
  ["observer-unavailable", { ...BASE, skips: 1, skipReason: "no-model" }],
  ["waiting-for-context", { ...BASE, skips: 1, skipReason: "no-context" }],
  ["paused", { ...BASE, enabled: false }],
  ["out-of-scope", { ...BASE, eligible: false }],
]

console.log("CLI/TUI model readback")
for (const [expected, status] of states) {
  const view = statusView(status)
  assert.equal(view.kind, expected)
  console.log(`status ${view.kind}: ${view.label}`)
}
const connecting = statusView(undefined, false)
assert.equal(connecting.kind, "connecting")
console.log(`status ${connecting.kind}: ${connecting.label}`)

const view = noteView(NOTE)
assert.equal(view.tag, "Heads up")
assert.equal(view.title, "Deletion runbook blocked")
assert.match(view.explanation, /Verify a restore first/)
console.log(`note tag: ${view.tag}`)
console.log(`note title: ${view.title}`)
console.log(`note line: ${view.line}`)
console.log(`note explanation: ${view.explanation.replace(/\n/g, " / ")}`)

const prompt = notePrompt(NOTE, "Is the restore verified?")
assert.match(prompt, /Is the restore verified\?/)
console.log("ask prompt: includes the note and the question")

for (const action of TUI_ACTIONS) {
  const effect = actionEffect(action.id)
  assert.ok(effect, action.id)
  const calls = []
  const result = await runAction(action.id, NOTE, {
    async deliver(note, options) {
      calls.push(`deliver(ask=${options.ask})`)
    },
    async markKnown() {
      calls.push("markKnown")
    },
    async clear(_note, verdict) {
      calls.push(`clear(${verdict ?? "no verdict"})`)
    },
  })
  console.log(`${action.label}: ${calls.join(" -> ")} [${result.steps.join(", ")}]`)
}

const failed = []
await assert.rejects(
  () =>
    runAction("useful", NOTE, {
      async deliver() {
        throw new Error("delivery failed")
      },
      async clear() {
        failed.push("clear")
      },
    }),
  /delivery failed/,
)
assert.deepEqual(failed, [])
console.log("delivery failure: note stays pending, clear is not called")

console.log("RESULT tui ok")
