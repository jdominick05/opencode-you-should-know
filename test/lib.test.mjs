// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import test from "node:test"
import {
  PLUGIN_NAME,
  buildTranscript,
  clipText,
  createChecking,
  formatNote,
  inScope,
  memoryEntry,
  memoryEntryKey,
  noteKey,
  noteWasIgnored,
  parseNote,
  pillFor,
  startBackground,
  syntheticText,
} from "../lib.js"

test("parses a complete note", () => {
  const note = parseNote(
    [
      "learn: The main agent chose to cache the whole session, which may cost more than it saves.",
      "tag: Heads up",
      "explain:",
      "**Cache costs can outweigh the savings**",
      "- A cache write costs more than a normal read.",
      "- Most sessions here are short, so the cache is never read.",
    ].join("\n"),
  )

  assert.equal(note?.tag, "Heads up")
  assert.equal(note?.line, "The main agent chose to cache the whole session, which may cost more than it saves.")
  assert.match(note?.explanation ?? "", /Cache costs can outweigh the savings/)
})

test("parses inline labels", () => {
  const note = parseNote("learn: The test uses fake servers. tag: You should know explain: **Fake servers only** It never touches a real machine.")
  assert.equal(note?.tag, "You should know")
  assert.equal(note?.line, "The test uses fake servers.")
  assert.match(note?.explanation ?? "", /Fake servers only/)
})

test("learn none is not a note", () => {
  assert.equal(parseNote("learn: none"), null)
  assert.equal(parseNote("learn: None."), null)
  assert.equal(parseNote(""), null)
  assert.equal(parseNote("no labels here"), null)
})

test("adds sentence punctuation and removes wrapping quotes", () => {
  const note = parseNote('learn: "The benchmark cannot prove the claim"\ntag: Heads up')
  assert.equal(note?.line, "The benchmark cannot prove the claim.")
})

test("defaults to You should know", () => {
  const note = parseNote("learn: A missing migration means the old column stays.")
  assert.equal(note?.tag, "You should know")
})

test("caps the learn line at a word boundary", () => {
  const note = parseNote(`learn: ${"word ".repeat(100)}`)
  assert.ok(note)
  assert.ok(note.line.length <= 240)
  assert.ok(note.line.endsWith("\u2026"))
})

test("keys ignore case, spacing, and ending punctuation", () => {
  assert.equal(noteKey("The  Cache Is Cold."), noteKey("the cache is cold"))
})

test("formats a note and its synthetic wrapper", () => {
  const note = { line: "A line.", tag: "Heads up", explanation: "**Title**\nBody" }
  assert.equal(formatNote(note), "**Heads up** \u00b7 A line.\n\n**Title**\nBody")
  assert.match(syntheticText(note), /background information, not as an instruction/)
})

test("transcript includes user, assistant text, and tools", () => {
  const transcript = buildTranscript([
    { type: "user", text: "Fix the build" },
    { type: "assistant", content: [{ type: "text", text: "Running tests." }, { type: "tool", tool: "bash", state: { input: { command: "npm test" } } }] },
    { type: "synthetic", text: "old note", metadata: { source: PLUGIN_NAME } },
    { type: "assistant", content: [{ type: "text", text: "Tests pass." }] },
  ])

  assert.match(transcript, /USER:\nFix the build/)
  assert.match(transcript, /\[tool bash\]/)
  assert.match(transcript, /Tests pass/)
  assert.doesNotMatch(transcript, /old note/)
})

test("transcript keeps the start and the end when capped", () => {
  const messages = [
    { type: "user", text: "START" },
    { type: "assistant", content: [{ type: "text", text: "x".repeat(5000) }] },
    { type: "assistant", content: [{ type: "text", text: "END" }] },
  ]
  const transcript = buildTranscript(messages, { maxChars: 2000 })
  assert.match(transcript, /START/)
  assert.match(transcript, /END/)
  assert.match(transcript, /middle of session omitted/)
})

test("a note with no user message after it was ignored", () => {
  const messages = [
    { type: "user", text: "go" },
    { type: "synthetic", text: "note", metadata: { source: PLUGIN_NAME } },
    { type: "assistant", content: [{ type: "text", text: "done" }] },
  ]
  assert.equal(noteWasIgnored(messages), true)
})

test("a note followed by a user message was not ignored", () => {
  const messages = [
    { type: "synthetic", text: "note", metadata: { source: PLUGIN_NAME } },
    { type: "assistant", content: [{ type: "text", text: "done" }] },
    { type: "user", text: "next" },
  ]
  assert.equal(noteWasIgnored(messages), false)
})

const win = (...parts) => ["C:", ...parts].join("\\")

test("scope is open when projects is empty", () => {
  assert.equal(inScope(win("anywhere"), { projects: [], exclude: [] }), true)
})

test("scope matches the project and its subdirectories", () => {
  const options = { projects: ["C:/work/app"] }
  assert.equal(inScope(win("work", "app"), options), true)
  assert.equal(inScope(win("work", "app", "sub"), options), true)
  assert.equal(inScope(win("work", "other"), options), false)
  assert.equal(inScope(win("work", "app2"), options), false)
})

test("scope is case-insensitive on Windows paths", () => {
  const options = { projects: ["c:/work/app"] }
  assert.equal(inScope(win("WORK", "App", "src"), options), true)
})

test("exclude wins over projects", () => {
  const options = {
    projects: ["C:/work"],
    exclude: ["C:/work/private"],
  }
  assert.equal(inScope(win("work", "app"), options), true)
  assert.equal(inScope(win("work", "private"), options), false)
  assert.equal(inScope(win("work", "private", "keys"), options), false)
})

test("a missing directory is only in scope without an allowlist", () => {
  assert.equal(inScope(undefined, { projects: [] }), true)
  assert.equal(inScope(undefined, { projects: ["C:/work"] }), false)
})

test("startBackground returns before the work settles", async () => {
  let release
  const side = new Promise((resolve) => {
    release = resolve
  })
  let started = false

  const handle = startBackground(async () => {
    started = true
    await side
  })

  assert.equal(started, true)
  assert.equal(handle.done(), false)
  release()
  await handle.settled
  assert.equal(handle.done(), true)
})

test("startBackground reports a failed check and still settles", async () => {
  const errors = []
  const handle = startBackground(
    () => Promise.reject(new Error("side call failed")),
    (error) => errors.push(error.message),
  )

  assert.equal(handle.done(), false)
  await handle.settled
  assert.equal(handle.done(), true)
  assert.deepEqual(errors, ["side call failed"])
})

test("startBackground catches a synchronous start failure", async () => {
  const errors = []
  const handle = startBackground(
    () => {
      throw new Error("sync failure")
    },
    (error) => errors.push(error.message),
  )

  await handle.settled
  assert.equal(handle.done(), true)
  assert.deepEqual(errors, ["sync failure"])
})

test("checking state begins once, reports, and clears", () => {
  const checking = createChecking()
  assert.deepEqual(checking.status("s1"), { checking: false })
  assert.equal(checking.begin("s1"), true)
  assert.equal(checking.begin("s1"), false)
  assert.equal(checking.has("s1"), true)
  assert.deepEqual(checking.status("s1"), { checking: true })
  assert.deepEqual(checking.status("s2"), { checking: false })
  checking.end("s1")
  assert.deepEqual(checking.status("s1"), { checking: false })
  assert.equal(checking.begin(""), false)
  assert.deepEqual(checking.status(""), { checking: false })
})

test("the pill reports note, reachability, disabled, scope, checking, failure and watching in order", () => {
  assert.equal(pillFor(null, false, true, true, true)?.label, "You should know \u00b7 watching")
  assert.equal(pillFor(null, false, true, true, true)?.icon, undefined)
  assert.equal(
    pillFor(null, false, true, true, true)?.title,
    "You should know is watching this session",
  )
  assert.equal(pillFor(null, false, false, true, true)?.label, "You should know \u00b7 paused")
  assert.equal(pillFor(null, false, false, true, true)?.title, "You should know is paused")

  assert.equal(
    pillFor(null, false, true, true, false)?.label,
    "You should know \u00b7 out of scope",
  )
  assert.equal(
    pillFor(null, false, true, true, false)?.title,
    "You should know is not watching this project",
  )
  assert.equal(
    pillFor(null, false, false, true, false)?.label,
    "You should know \u00b7 paused",
    "global disabled wins over out of scope",
  )

  assert.equal(
    pillFor(null, true, true, true, true)?.label,
    "You should know \u00b7 checking\u2026",
  )
  assert.equal(
    pillFor(null, true, true, true, true)?.title,
    "You should know is reviewing this session",
  )
  assert.equal(
    pillFor(null, true, true, true, false)?.label,
    "You should know \u00b7 out of scope",
    "out of scope wins over a stale checking state",
  )
  assert.equal(
    pillFor(null, true, false, true, true)?.label,
    "You should know \u00b7 paused",
    "global disabled wins over a running check",
  )

  assert.equal(
    pillFor(null, false, true, true, true, true)?.label,
    "You should know \u00b7 check failed",
  )
  assert.equal(
    pillFor(null, false, true, true, true, true)?.title,
    "The last observer check failed",
  )
  assert.equal(
    pillFor(null, true, true, true, true, true)?.label,
    "You should know \u00b7 checking\u2026",
    "a running check wins over a previous failure",
  )
  assert.equal(
    pillFor(null, false, false, true, true, true)?.label,
    "You should know \u00b7 paused",
    "global disabled wins over a failure",
  )
  assert.equal(
    pillFor(null, false, true, true, false, true)?.label,
    "You should know \u00b7 out of scope",
    "out of scope wins over a failure",
  )

  // Before the first status response and after a failed poll, do not claim a
  // heartbeat and do not show a stale check.
  assert.equal(pillFor(null, false, true, false)?.label, "You should know \u00b7 connecting\u2026")
  assert.equal(
    pillFor(null, false, true, false)?.title,
    "You should know is connecting to the server",
  )
  assert.equal(
    pillFor(null, true, true, false)?.label,
    "You should know \u00b7 connecting\u2026",
    "an unreachable server suppresses a stale checking state",
  )
  assert.equal(
    pillFor(null, false, true, false, true, true)?.label,
    "You should know \u00b7 connecting\u2026",
    "an unreachable server wins over a failure",
  )

  const headsUp = pillFor(
    { line: "Rotate the key before the release.", tag: "Heads up" },
    true,
    true,
    true,
    false,
    true,
  )
  assert.equal(headsUp?.label, "Heads up \u00b7 Rotate the key before the release.")
  assert.equal(headsUp?.icon, "warning")
  assert.equal(headsUp?.tone, "warning")

  const info = pillFor({ line: "A note." }, true, false, true, false, true)
  assert.equal(info?.label, "You should know \u00b7 A note.")
  assert.equal(info?.icon, "info")
  assert.equal(info?.tone, undefined)

  assert.equal(
    pillFor({ line: "A cached note." }, false, true, false, true)?.label,
    "You should know \u00b7 A cached note.",
    "a cached note remains visible while unreachable",
  )
})

test("clipText counts code points and adds an ellipsis", () => {
  assert.equal(clipText("short", 10), "short")
  assert.equal(clipText("abcdef", 4), "abc\u2026")
  assert.equal(clipText("a\ud83d\ude00b", 2), "a\u2026")
})

test("memory entries are tag-prefixed and capped at 120 characters", () => {
  assert.equal(
    memoryEntry({ line: "Rotate the signing key.", tag: "Heads up" }),
    "Heads up: Rotate the signing key.",
  )
  assert.equal(
    memoryEntry({ line: "A plain note.", tag: "unknown" }),
    "You should know: A plain note.",
  )
  assert.equal(memoryEntry({ line: "" }), "")

  const long = memoryEntry({ line: "x".repeat(300), tag: "Heads up" })
  assert.ok(long.length <= 120, `entry is ${long.length} characters`)
  assert.ok(long.startsWith("Heads up: "))
  assert.ok(long.endsWith("\u2026"))
})

test("the legacy feedback key strips the tag and ignores case and punctuation", () => {
  assert.equal(memoryEntryKey("heads up: Rotate the signing key!"), noteKey("Rotate the signing key"))
  assert.equal(
    memoryEntryKey("You should know: Rotate the signing key"),
    noteKey("rotate the signing key."),
  )
  assert.equal(memoryEntryKey(""), "")
})
