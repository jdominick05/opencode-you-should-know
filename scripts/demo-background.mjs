// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import { createChecking, pillFor, startBackground } from "../lib.js"

const sessionID = "ses_demo"
const checking = createChecking()

let release
const side = new Promise((resolve) => {
  release = resolve
})

let sideStarted = false
let completed = false
let steers = 0

// The real scheduler the idle hook uses: it starts the check and returns the
// handle without waiting for the side call.
const handle = startBackground(async () => {
  sideStarted = true
  checking.begin(sessionID)
  try {
    await side
    completed = true
  } finally {
    checking.end(sessionID)
  }
})

assert.equal(sideStarted, true, "the check should start synchronously")
assert.equal(handle.done(), false, "the starter must return before the check settles")
assert.deepEqual(checking.status(sessionID), { checking: true })

// The idle hook has returned, so the session accepts a steer while the side
// call is still pending.
steers += 1
assert.equal(steers, 1, "the steer should run while the check is pending")
assert.equal(handle.done(), false)

const checkingPill = pillFor(null, true)
assert.equal(checkingPill?.label, "You should know \u00b7 checking\u2026")

const note = { line: "Rotate the key before the release.", tag: "Heads up" }
const notePill = pillFor(note, true)
assert.equal(notePill?.label, "Heads up \u00b7 Rotate the key before the release.")
assert.notEqual(notePill?.label, checkingPill?.label, "a pending note should win over checking")
assert.equal(pillFor(null, false, true, true, true)?.label, "You should know \u00b7 watching")
assert.equal(pillFor(null, false, false, true, true)?.label, "You should know \u00b7 paused")
assert.equal(
  pillFor(null, false, true, true, false)?.label,
  "You should know \u00b7 out of scope",
)
assert.equal(
  pillFor(null, false, false, true, false)?.label,
  "You should know \u00b7 paused",
  "disabled wins over out of scope",
)
assert.equal(
  pillFor(null, true, true, false)?.label,
  "You should know \u00b7 checking\u2026",
  "a running check wins over connecting",
)
assert.equal(pillFor(null, false, true, false)?.label, "You should know \u00b7 connecting\u2026")
assert.equal(
  pillFor(note, false, true, false, true)?.label,
  "Heads up \u00b7 Rotate the key before the release.",
  "a cached note stays visible while unreachable",
)
assert.equal(
  pillFor(note, false, true, true, false)?.label,
  "Heads up \u00b7 Rotate the key before the release.",
  "a cached note stays visible out of scope",
)
assert.equal(
  pillFor(null, false, true, true, true, true)?.label,
  "You should know \u00b7 check failed",
)
assert.equal(
  pillFor(null, true, true, true, true, true)?.label,
  "You should know \u00b7 checking\u2026",
  "a running check wins over a previous failure",
)
assert.equal(
  pillFor(null, false, true, true, true, false, "no-model")?.label,
  "You should know \u00b7 observer unavailable",
)
assert.equal(
  pillFor(null, false, true, true, true, false, "no-context")?.label,
  "You should know \u00b7 waiting for context",
)
assert.equal(
  pillFor(null, false, true, true, true, true, "no-model")?.label,
  "You should know \u00b7 check failed",
  "a failure wins over a skip",
)
assert.equal(
  pillFor(null, true, true, true, true, true, "no-model")?.label,
  "You should know \u00b7 checking\u2026",
  "a running check wins over a skip",
)

release()
await handle.settled
assert.equal(handle.done(), true, "the settled handle should report completion")
assert.equal(completed, true, "the side call should complete")
assert.deepEqual(checking.status(sessionID), { checking: false })

console.log("RESULT background ok")
