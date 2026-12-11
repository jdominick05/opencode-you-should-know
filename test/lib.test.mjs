// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import {
  PLUGIN_NAME,
  buildTranscript,
  clipText,
  createChecking,
  createNoteIdRegistry,
  formatNote,
  formatNoteBasis,
  hasRecentUserMessage,
  inScope,
  isPersonInputTool,
  mergeAfkNoteIdEntries,
  normalizeAfkNoteId,
  normalizeAfkNoteIdEntries,
  memoryEntry,
  memoryEntryKey,
  noteIsStatusNote,
  noteKey,
  noteLooksResolved,
  noteWasIgnored,
  parseNote,
  pillFor,
  resolveAfkNoteId,
  resolveAfkNoteIdEntry,
  redactSecrets,
  snapshotBasedOnAt,
  startBackground,
  syntheticText,
} from "../lib.js"

// Mirrors the server-side key (#135): SHA-256 hex of the normalized line.
// The tests may use `node:crypto`; `lib.js` itself must not.
function afkKey(line) {
  return createHash("sha256").update(noteKey(line)).digest("hex")
}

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

test("formatNoteBasis renders a valid basedOnAt as an ISO line", () => {
  const basedOnAt = Date.UTC(2026, 11, 11, 0, 30, 0)
  assert.equal(
    formatNoteBasis({ basedOnAt }),
    "Based on the session up to 2026-12-11T00:30:00.000Z",
  )
})

test("formatNoteBasis is empty when basedOnAt is absent", () => {
  assert.equal(formatNoteBasis({ line: "A line.", tag: "Heads up" }), "")
  assert.equal(formatNoteBasis({}), "")
  assert.equal(formatNoteBasis(null), "")
  assert.equal(formatNoteBasis(undefined), "")
})

test("formatNoteBasis is empty for invalid basedOnAt values", () => {
  for (const basedOnAt of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    0,
    -1,
    "2026-12-11T00:30:00.000Z",
    "1765493400000",
    null,
    true,
    {},
    9e15,
  ]) {
    assert.equal(formatNoteBasis({ basedOnAt }), "", String(basedOnAt))
  }
})

test("formatNote appends the basis line only when basedOnAt is present", () => {
  const basedOnAt = Date.UTC(2026, 11, 11, 0, 30, 0)
  const withBasis = { line: "A line.", tag: "Heads up", explanation: "**Title**\nBody", basedOnAt }
  assert.equal(
    formatNote(withBasis),
    "**Heads up** \u00b7 A line.\n\n**Title**\nBody\n\nBased on the session up to 2026-12-11T00:30:00.000Z",
  )
  assert.match(syntheticText(withBasis), /Based on the session up to 2026-12-11T00:30:00\.000Z/)
  const withoutBasis = { line: "A line.", tag: "Heads up", explanation: "**Title**\nBody" }
  assert.doesNotMatch(formatNote(withoutBasis), /Based on the session/)
  assert.doesNotMatch(syntheticText(withoutBasis), /Based on the session/)
})

test("snapshotBasedOnAt takes the newest message timestamp in the snapshot", () => {
  const first = Date.UTC(2026, 11, 11, 0, 10, 0)
  const newest = Date.UTC(2026, 11, 11, 0, 30, 0)
  assert.equal(
    snapshotBasedOnAt([
      { type: "user", time: { created: first } },
      { type: "assistant", time: { created: newest } },
    ]),
    newest,
  )
  // A trailing message without a timestamp falls back to the newest timed one.
  assert.equal(
    snapshotBasedOnAt([
      { type: "assistant", time: { created: newest } },
      { type: "assistant" },
    ]),
    newest,
  )
  // Flatter host spellings and ISO strings are accepted.
  assert.equal(snapshotBasedOnAt([{ timestamp: newest }]), newest)
  assert.equal(snapshotBasedOnAt([{ createdAt: "2026-12-11T00:30:00.000Z" }]), newest)
  assert.equal(snapshotBasedOnAt([{ info: { time: { created: newest } } }]), newest)
  assert.equal(snapshotBasedOnAt([{ time: { created: { epochMillis: newest } } }]), newest)
  // An invalid value on a message does not hide a valid one on the same message.
  assert.equal(snapshotBasedOnAt([{ time: { created: 0 }, at: newest }]), newest)
})

test("snapshotBasedOnAt is undefined when no message carries a timestamp", () => {
  assert.equal(snapshotBasedOnAt([]), undefined)
  assert.equal(snapshotBasedOnAt([{ type: "assistant" }, { type: "user" }]), undefined)
  assert.equal(snapshotBasedOnAt([{ time: { created: "not a date" } }]), undefined)
  assert.equal(snapshotBasedOnAt([{ time: { created: Number.NaN } }]), undefined)
  assert.equal(snapshotBasedOnAt(null), undefined)
  assert.equal(snapshotBasedOnAt(undefined), undefined)
})

test("normalizeAfkNoteId canonicalizes usable ids and refuses the rest", () => {
  assert.equal(normalizeAfkNoteId("n17-g1"), "n17-g1")
  assert.equal(normalizeAfkNoteId("N17-G1"), "n17-g1")
  assert.equal(normalizeAfkNoteId("  n007-g1 "), "n7-g1")
  // The generation suffix is required: a bare sequence cannot prove which
  // registry lifetime issued it, so it is refused rather than guessed.
  assert.equal(normalizeAfkNoteId("n17"), "")
  assert.equal(normalizeAfkNoteId("17"), "")
  assert.equal(normalizeAfkNoteId(17), "")
  assert.equal(normalizeAfkNoteId(""), "")
  assert.equal(normalizeAfkNoteId("n"), "")
  assert.equal(normalizeAfkNoteId("n0-g1"), "")
  assert.equal(normalizeAfkNoteId("n17-"), "")
  assert.equal(normalizeAfkNoteId("note-1"), "")
  assert.equal(normalizeAfkNoteId(null), "")
  assert.equal(normalizeAfkNoteId(undefined), "")
})

test("the AFK note id registry issues generation-tagged ids and resolves line/tag", () => {
  const registry = createNoteIdRegistry({ generation: "g1" })
  const first = { line: "Rotate the signing key before the release.", tag: "Heads up" }
  const second = { line: "The artifact is written before tests pass.", tag: "You should know" }

  assert.equal(registry.generation, "g1")
  assert.equal(registry.issue("ses_one", first), "n1-g1")
  assert.equal(registry.issue("ses_one", second), "n2-g1")
  // The sequence is registry-wide, so another session never reissues an id.
  assert.equal(registry.issue("ses_two", second), "n3-g1")

  assert.deepEqual(registry.resolve("ses_one", "n1-g1"), first)
  assert.deepEqual(registry.resolve("ses_one", "N2-G1"), second)
  // Resolution is scoped to the issuing session.
  assert.equal(registry.resolve("ses_two", "n1-g1"), null)
  assert.deepEqual(registry.resolve("ses_two", "n3-g1"), second)
  assert.equal(registry.resolve("ses_one", "n999-g1"), null)
  assert.equal(registry.resolve("ses_one", "n1-g999"), null)
  assert.equal(registry.resolve("ses_one", "n1"), null, "a bare sequence has no generation to trust")
  assert.equal(registry.resolve("ses_one", "bogus"), null)
  assert.equal(registry.has("ses_one", "n1-g1"), true)
  assert.equal(registry.has("ses_one", "n999-g1"), false)

  // Resolved entries are copies: mutating one cannot corrupt the map.
  const resolved = registry.resolve("ses_one", "n1-g1")
  resolved.line = "Tampered."
  assert.equal(registry.resolve("ses_one", "n1-g1")?.line, first.line)

  // An empty line issues no id and stores nothing.
  assert.equal(registry.issue("ses_one", { line: "  ", tag: "Heads up" }), "")
  assert.equal(registry.issue("ses_one", second), "n4-g1", "the sequence only advances on a stored note")

  // Without an injected generation the ids are still generation-tagged.
  const generated = createNoteIdRegistry().issue("ses_one", first)
  assert.match(generated, /^n1-[a-z0-9]+$/)
})

test("an AFK note id from a previous registry generation never resolves after a reset", () => {
  const before = createNoteIdRegistry({ generation: "g1" })
  const oldNote = { line: "The old note line from the earlier prompt.", tag: "Heads up" }
  const oldId = before.issue("ses_reset", oldNote)
  assert.equal(oldId, "n1-g1")
  assert.deepEqual(before.resolve("ses_reset", oldId), oldNote)

  // A restart is a new registry: the sequence restarts, the generation does not.
  const after = createNoteIdRegistry({ generation: "g2" })
  const newNote = { line: "A new unrelated note after the restart.", tag: "You should know" }
  const newId = after.issue("ses_reset", newNote)
  assert.equal(newId, "n1-g2")

  assert.equal(after.resolve("ses_reset", oldId), null, "the stale id must not alias the new note")
  assert.deepEqual(after.resolve("ses_reset", newId), newNote, "same-generation ids still resolve")
  // The previous lifetime keeps resolving its own id; only the new registry refuses it.
  assert.deepEqual(before.resolve("ses_reset", oldId), oldNote)
})

test("session eviction never reissues an AFK note id within one registry", () => {
  const registry = createNoteIdRegistry({ generation: "g1", maxSessions: 1 })
  const noteA = { line: "First note for session A.", tag: "Heads up" }
  const noteB = { line: "A note for session B.", tag: "You should know" }
  const noteA2 = { line: "Second note for session A.", tag: "Heads up" }

  const oldA = registry.issue("ses_a", noteA)
  assert.equal(oldA, "n1-g1")
  assert.equal(registry.issue("ses_b", noteB), "n2-g1", "issuing in B evicts A (maxSessions: 1)")
  assert.equal(registry.resolve("ses_a", oldA), null, "A is evicted, so its id is gone")

  const newA = registry.issue("ses_a", noteA2)
  assert.equal(newA, "n3-g1", "the monotonic sequence never reissues n1-g1 to A")
  assert.equal(registry.resolve("ses_a", oldA), null, "the old A id must not resolve to the new line")
  assert.deepEqual(registry.resolve("ses_a", newA), noteA2)
})

test("the AFK note id registry is bounded per session", () => {
  const registry = createNoteIdRegistry({ generation: "g1", maxPerSession: 2 })
  const note = (line) => ({ line, tag: "You should know" })
  assert.equal(registry.issue("ses_bounded", note("First line.")), "n1-g1")
  assert.equal(registry.issue("ses_bounded", note("Second line.")), "n2-g1")
  assert.equal(registry.issue("ses_bounded", note("Third line.")), "n3-g1")
  assert.equal(registry.resolve("ses_bounded", "n1-g1"), null, "the oldest id is evicted")
  assert.deepEqual(registry.resolve("ses_bounded", "n2-g1"), note("Second line."))
  assert.deepEqual(registry.resolve("ses_bounded", "n3-g1"), note("Third line."))
})

test("persisted AFK note id entries normalize, merge and resolve by exact session and id via seen", () => {
  const stored = {
    entries: [
      { id: "N1-G1", sessionID: "ses_one", key: afkKey("First kept line.").toUpperCase(), tag: "Heads up", at: 10 },
      // A duplicate exact session+id: the newest `at` wins.
      { id: "n1-g1", sessionID: "ses_one", key: afkKey("Stale duplicate line."), tag: "You should know", at: 5 },
      { id: "n2-g1", sessionID: "ses_one", key: afkKey("Second kept line."), tag: "bogus tag", at: 20 },
      { id: "n1-g2", sessionID: "ses_two", key: afkKey("Another session line."), tag: "Heads up", at: 30 },
      // Invalid entries are dropped, never guessed at: a bare sequence, a
      // short/non-hex key with no line to migrate from, and missing sessions.
      { id: "n9", sessionID: "ses_one", key: afkKey("Bare sequence has no generation."), tag: "Heads up", at: 40 },
      { id: "n3-g1", sessionID: "ses_one", key: "not-a-hash", tag: "Heads up", at: 50 },
      { id: "n4-g1", sessionID: "", key: afkKey("No session line."), tag: "Heads up", at: 60 },
      { id: "n5-g1", key: afkKey("Missing session line."), tag: "Heads up", at: 70 },
      "not an entry",
      null,
    ],
  }

  const normalized = normalizeAfkNoteIdEntries(stored)
  assert.deepEqual(normalized, [
    { id: "n1-g1", sessionID: "ses_one", key: afkKey("First kept line."), tag: "Heads up", at: 10 },
    { id: "n2-g1", sessionID: "ses_one", key: afkKey("Second kept line."), tag: "You should know", at: 20 },
    { id: "n1-g2", sessionID: "ses_two", key: afkKey("Another session line."), tag: "Heads up", at: 30 },
  ])
  for (const entry of normalized) {
    assert.deepEqual(Object.keys(entry).sort(), ["at", "id", "key", "sessionID", "tag"])
  }
  // The bare array form loads the same way, and junk loads as an empty map.
  assert.deepEqual(normalizeAfkNoteIdEntries(stored.entries), normalized)
  assert.deepEqual(normalizeAfkNoteIdEntries(undefined), [])
  assert.deepEqual(normalizeAfkNoteIdEntries({ entries: "nope" }), [])

  const merged = mergeAfkNoteIdEntries(stored, {
    id: "n7-g9",
    sessionID: "ses_one",
    key: afkKey("Newly issued line."),
    tag: "Heads up",
    at: 80,
  })
  assert.equal(merged.length, 4, "merging adds the new id without dropping the existing ones")
  assert.deepEqual(merged.at(-1), {
    id: "n7-g9",
    sessionID: "ses_one",
    key: afkKey("Newly issued line."),
    tag: "Heads up",
    at: 80,
  })

  const seen = [
    "First kept line.",
    "Second kept line.",
    "Another session line.",
    "Newly issued line.",
  ]
  assert.deepEqual(resolveAfkNoteIdEntry(merged, "ses_one", "n1-g1"), {
    id: "n1-g1",
    sessionID: "ses_one",
    key: afkKey("First kept line."),
    tag: "Heads up",
    at: 10,
  })
  assert.deepEqual(resolveAfkNoteId(merged, "ses_one", "n1-g1", seen, afkKey), {
    line: "First kept line.",
    tag: "Heads up",
  })
  assert.deepEqual(resolveAfkNoteId(merged, "ses_one", "N7-G9", seen, afkKey), {
    line: "Newly issued line.",
    tag: "Heads up",
  })
  // Exact session and exact id only: no cross-session or cross-note fallback.
  assert.equal(resolveAfkNoteId(merged, "ses_two", "n1-g1", seen, afkKey), null)
  assert.deepEqual(resolveAfkNoteId(merged, "ses_two", "n1-g2", seen, afkKey), {
    line: "Another session line.",
    tag: "Heads up",
  })
  assert.equal(resolveAfkNoteId(merged, "ses_one", "n999-g9", seen, afkKey), null)
  assert.equal(resolveAfkNoteId(merged, "ses_one", "n1", seen, afkKey), null, "a bare sequence never resolves")
  assert.equal(resolveAfkNoteId(merged, "", "n1-g1", seen, afkKey), null)
  assert.equal(resolveAfkNoteId(undefined, "ses_one", "n1-g1", seen, afkKey), null)
  // Resolution needs `seen` and a hasher: without either there is no line to
  // return, and a map entry whose line left `seen` is refused, never aliased
  // to a different seen line.
  assert.equal(resolveAfkNoteId(merged, "ses_one", "n1-g1"), null)
  assert.equal(resolveAfkNoteId(merged, "ses_one", "n1-g1", [], afkKey), null)
  assert.equal(
    resolveAfkNoteId(merged, "ses_one", "n1-g1", ["Second kept line."], afkKey),
    null,
    "an entry whose line is no longer in seen is refused, not aliased",
  )
})

test("legacy persisted AFK note id entries migrate to a hash key and drop the line", () => {
  const legacyLine = "Legacy distinctive line that must leave the id map."
  const stored = {
    entries: [
      { id: "n1-gold", sessionID: "ses_one", line: legacyLine, tag: "Heads up", at: 10 },
      // A stray line alongside a valid key is dropped, the key kept.
      {
        id: "n2-gold",
        sessionID: "ses_one",
        key: afkKey("Second kept line."),
        line: "Stray text beside a valid key.",
        tag: "You should know",
        at: 20,
      },
      // No usable line and no key: dropped rather than kept unkeyed.
      { id: "n3-gold", sessionID: "ses_one", line: "  ", tag: "Heads up", at: 30 },
      { id: "n4-gold", sessionID: "ses_one", tag: "Heads up", at: 40 },
    ],
  }

  // Without a hasher a legacy entry cannot be migrated and is dropped.
  assert.deepEqual(
    normalizeAfkNoteIdEntries(stored).map((entry) => entry.id),
    ["n2-gold"],
  )

  const migrated = normalizeAfkNoteIdEntries(stored, { keyForLine: afkKey })
  assert.deepEqual(migrated, [
    { id: "n1-gold", sessionID: "ses_one", key: afkKey(legacyLine), tag: "Heads up", at: 10 },
    { id: "n2-gold", sessionID: "ses_one", key: afkKey("Second kept line."), tag: "You should know", at: 20 },
  ])
  assert.equal(JSON.stringify(migrated).includes(legacyLine), false, "no legacy line survives migration")
  assert.equal(JSON.stringify(migrated).includes("Stray text"), false)
  for (const entry of migrated) {
    assert.deepEqual(Object.keys(entry).sort(), ["at", "id", "key", "sessionID", "tag"])
  }

  // A merge against an old-format map rewrites it sanitized, keeping valid
  // new-format entries untouched.
  const merged = mergeAfkNoteIdEntries(
    stored,
    { id: "n9-gnew", sessionID: "ses_one", key: afkKey("Newly issued line."), tag: "Heads up", at: 90 },
    { keyForLine: afkKey },
  )
  assert.deepEqual(
    merged.map((entry) => entry.id),
    ["n1-gold", "n2-gold", "n9-gnew"],
  )
  assert.equal(JSON.stringify(merged).includes(legacyLine), false)

  // The migrated id resolves through `seen` (line + stored tag); once the
  // line leaves `seen` it is refused and never aliased to another line.
  assert.deepEqual(resolveAfkNoteId(stored, "ses_one", "n1-gold", [legacyLine], afkKey), {
    line: legacyLine,
    tag: "Heads up",
  })
  assert.equal(resolveAfkNoteId(stored, "ses_one", "n1-gold", [], afkKey), null)
  assert.equal(
    resolveAfkNoteId(stored, "ses_one", "n1-gold", ["Second kept line."], afkKey),
    null,
    "a migrated id whose line left seen is refused, not aliased",
  )
  assert.deepEqual(resolveAfkNoteIdEntry(stored, "ses_one", "n1-gold", afkKey), {
    id: "n1-gold",
    sessionID: "ses_one",
    key: afkKey(legacyLine),
    tag: "Heads up",
    at: 10,
  })
})

test("the persisted AFK note id map prunes the oldest ids without aliasing across generations", () => {
  const seen = ["Generation A line.", "Generation B line.", "Next generation B line."]
  let entries = []
  entries = mergeAfkNoteIdEntries(
    entries,
    { id: "n1-ga", sessionID: "ses_one", key: afkKey("Generation A line."), tag: "Heads up", at: 1 },
    { max: 2 },
  )
  entries = mergeAfkNoteIdEntries(
    entries,
    { id: "n1-gb", sessionID: "ses_one", key: afkKey("Generation B line."), tag: "You should know", at: 2 },
    { max: 2 },
  )
  // Same sequence number, different generation: both exact ids coexist and
  // each resolves only its own line.
  assert.deepEqual(resolveAfkNoteId(entries, "ses_one", "n1-ga", seen, afkKey), {
    line: "Generation A line.",
    tag: "Heads up",
  })
  assert.deepEqual(resolveAfkNoteId(entries, "ses_one", "n1-gb", seen, afkKey), {
    line: "Generation B line.",
    tag: "You should know",
  })

  entries = mergeAfkNoteIdEntries(
    entries,
    { id: "n2-gb", sessionID: "ses_one", key: afkKey("Next generation B line."), tag: "Heads up", at: 3 },
    { max: 2 },
  )
  assert.equal(entries.length, 2, "the persisted map stays bounded")
  assert.equal(
    resolveAfkNoteId(entries, "ses_one", "n1-ga", seen, afkKey),
    null,
    "the pruned oldest id is refused, not aliased to a surviving note",
  )
  assert.deepEqual(resolveAfkNoteId(entries, "ses_one", "n1-gb", seen, afkKey), {
    line: "Generation B line.",
    tag: "You should know",
  })
  assert.deepEqual(resolveAfkNoteId(entries, "ses_one", "n2-gb", seen, afkKey), {
    line: "Next generation B line.",
    tag: "Heads up",
  })
})

test("hasRecentUserMessage sees only timestamped user messages inside the window", () => {
  const now = Date.UTC(2026, 11, 11, 12, 0, 0)
  const userAt = (ms) => ({ type: "user", text: "Continue.", time: { created: ms } })
  const assistantAt = (ms) => ({ type: "assistant", time: { created: ms } })

  assert.equal(hasRecentUserMessage([assistantAt(now - 60_000), userAt(now - 30_000)], now), true)
  assert.equal(hasRecentUserMessage([userAt(now - 6 * 60_000)], now), false)
  assert.equal(hasRecentUserMessage([userAt(now - 30_000), assistantAt(now)], now), true)
  assert.equal(hasRecentUserMessage([assistantAt(now - 1_000)], now), false)
  // Untouched shapes prove nothing: no timestamp, no usable timestamp, no array.
  assert.equal(hasRecentUserMessage([{ type: "user", text: "Continue." }], now), false)
  assert.equal(hasRecentUserMessage([{ type: "user", time: { created: "soon" } }], now), false)
  assert.equal(hasRecentUserMessage([], now), false)
  assert.equal(hasRecentUserMessage(null, now), false)
  assert.equal(hasRecentUserMessage(undefined, now), false)
  // The role spellings a host adapter may use count too.
  assert.equal(hasRecentUserMessage([{ role: "user", timestamp: now - 1_000 }], now), true)
  assert.equal(hasRecentUserMessage([{ info: { role: "user" }, createdAt: now - 1_000 }], now), true)
  // A custom window narrows the judgement.
  assert.equal(hasRecentUserMessage([userAt(now - 30_000)], now, 10_000), false)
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

test("transcript preserves interleaved text and tool order within an assistant message", () => {
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        { type: "tool", tool: "grep", state: { input: { pattern: "first" } } },
        { type: "text", text: "A failed, retrying" },
        { type: "tool", tool: "bash", state: { input: { command: "npm test" } } },
        { type: "text", text: "B is running" },
      ],
    },
  ])

  assert.equal(
    transcript,
    [
      "ASSISTANT:",
      '[tool grep] {"pattern":"first"}',
      "A failed, retrying",
      '[tool bash] {"command":"npm test"}',
      "B is running",
    ].join("\n"),
  )
})

test("transcript appends a tail of recent tool outputs in place", () => {
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        { type: "text", text: "before" },
        {
          type: "tool",
          tool: "bash",
          state: { input: { command: "npm test" }, output: "early log line\nRESULT PASS exit 0" },
        },
        { type: "text", text: "after" },
      ],
    },
  ])

  assert.equal(
    transcript,
    [
      "ASSISTANT:",
      "before",
      '[tool bash] {"command":"npm test"}',
      "[tool bash output, tail] early log line",
      "RESULT PASS exit 0",
      "after",
    ].join("\n"),
  )
})

test("transcript keeps only the tail of a long recent tool output, with a marker", () => {
  const output = `OUTPUT-START ${"x".repeat(600)} RESULT FAIL exit 3`
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [{ type: "tool", tool: "bash", state: { input: { command: "npm test" }, output } }],
    },
  ])

  assert.match(transcript, /\[tool bash output, tail\] \[\.\.\. \d+ chars omitted\] /)
  assert.match(transcript, /RESULT FAIL exit 3/)
  assert.doesNotMatch(transcript, /OUTPUT-START/)
  const omitted = Number(/\[\.\.\. (\d+) chars omitted\]/.exec(transcript)?.[1])
  assert.equal(omitted, output.length - 400)
})

test("transcript surfaces a recent tool error as the output tail", () => {
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        {
          type: "tool",
          tool: "bash",
          state: { status: "error", input: { command: "make" }, error: "make failed: exit 2" },
        },
      ],
    },
  ])

  assert.match(transcript, /\[tool bash output, tail\] make failed: exit 2/)
})

test("transcript omits outputs of older tool calls", () => {
  const calls = Array.from({ length: 6 }, (_, index) => ({
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "bash",
        state: {
          input: { command: `step ${index}` },
          output: index === 0 ? "OLD-OUTPUT-END" : `output ${index}`,
        },
      },
    ],
  }))
  const transcript = buildTranscript(calls)

  assert.doesNotMatch(transcript, /OLD-OUTPUT-END/)
  assert.match(transcript, /\[tool bash output, tail\] output 5/)
})

test("isPersonInputTool covers person-input names and namespaced variants", () => {
  const personTools = [
    "question",
    "ask",
    "ask_user",
    "askuser",
    "askUser",
    "ask-user",
    "form",
    "permission",
    "permission_request",
    "request_permission",
    "permissionRequest",
    "requestPermission",
    "approval",
    "request_approval",
    "requestApproval",
    "confirm",
    "confirmation",
    "opencode.question",
    "mcp:ask-user",
    "mcp:request-permission",
    "QUESTION",
    "tools/approval",
  ]
  for (const name of personTools) {
    assert.equal(isPersonInputTool(name), true, `${name} is a person-input tool`)
  }
  // #123: only the exact known names match. Machine-shaped names that merely
  // contain a person-input token, look-alikes, and any name outside the known
  // set are not person input.
  const otherTools = [
    "bash",
    "task",
    "grep",
    "read",
    "inform",
    "format",
    "check_permission",
    "get_approval_status",
    "permission_check",
    "check_ask",
    "opencode.check_permission",
    "tools/check_permission",
    "questions",
    "confirmed",
    "confirmed-answer",
    "question_tool",
    "confirm_dialog",
    "AskUserQuestion",
    "question.bash",
    "",
  ]
  for (const name of otherTools) {
    assert.equal(isPersonInputTool(name), false, `${name} is not a person-input tool`)
  }
  assert.equal(isPersonInputTool(null), false)
  assert.equal(isPersonInputTool(undefined), false)
  assert.equal(isPersonInputTool(42), false)
  assert.equal(isPersonInputTool({}), false)
})

test("a person answer stays in the transcript after 10 more tool calls", () => {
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
  const transcript = buildTranscript(calls)

  // The decision survives far beyond the recent-tool window, labelled as
  // the person's answer and not duplicated as a tool output tail.
  assert.match(transcript, /\[person answered\] \{"answers":\[\{"header":"Proceed\?","answer":"Yes, round 3 \(Recommended\)"\}\]\}/)
  assert.doesNotMatch(transcript, /\[tool question output, tail\]/)
  // A normal tool output of the same age is still omitted.
  assert.doesNotMatch(transcript, /OLD-NORMAL-OUTPUT/)
  assert.match(transcript, /\[tool bash output, tail\] output 9/)
})

test("a check_permission output is not a person answer and follows the normal recency rules", () => {
  const calls = [
    {
      type: "assistant",
      content: [
        {
          type: "tool",
          tool: "check_permission",
          state: { input: { path: "src" }, output: "OLD-MACHINE-PERMISSION-OUTPUT" },
        },
        {
          type: "tool",
          tool: "bash",
          state: { input: { command: "step 0" }, output: "output 0" },
        },
      ],
    },
    ...Array.from({ length: 8 }, (_, index) => ({
      type: "assistant",
      content: [
        {
          type: "tool",
          tool: "bash",
          state: { input: { command: `step ${index + 1}` }, output: `output ${index + 1}` },
        },
      ],
    })),
    {
      type: "assistant",
      content: [
        {
          type: "tool",
          tool: "check_permission",
          state: { input: { path: "src" }, output: "RECENT-MACHINE-PERMISSION-OUTPUT" },
        },
        {
          type: "tool",
          tool: "bash",
          state: { input: { command: "step 9" }, output: "output 9" },
        },
      ],
    },
  ]
  const transcript = buildTranscript(calls)

  // #123: a machine tool that merely contains the `permission` token is never
  // rendered as the person's decision, at any age.
  assert.doesNotMatch(transcript, /\[person answered\]/)
  // The old machine output follows the normal rule and is omitted...
  assert.doesNotMatch(transcript, /OLD-MACHINE-PERMISSION-OUTPUT/)
  // ...while the same tool inside the recent window gets the normal tail.
  assert.match(transcript, /\[tool check_permission output, tail\] RECENT-MACHINE-PERMISSION-OUTPUT/)
})

test("a person answer is capped at the person-answer budget, with a marker", () => {
  const answer = `Chosen: proceed ${"x".repeat(600)}`
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        { type: "tool", tool: "opencode.question", state: { input: {}, output: answer } },
      ],
    },
  ])
  const line = transcript.split("\n").find((item) => item.startsWith("[person answered]"))
  assert.ok(line, "the person answer line is present")
  assert.match(line, /Chosen: proceed/)
  assert.match(line, /\[\.\.\. \d+ chars omitted\]/)
  assert.ok(line.length <= "[person answered] ".length + 400, "the answer stays within its budget")
  assert.equal(line.includes("x".repeat(600)), false)
})

test("a repo fixture keeps which SHA belongs to which repository", () => {
  const consumerSha = "a".repeat(40)
  const dependencySha = "b".repeat(40)
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        {
          type: "text",
          text: `The consumer gate ran at base consumer@${consumerSha}, which pins the dependency at that revision. The dependency main has since moved to dependency@${dependencySha}, independently of the consumer.`,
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

  assert.ok(transcript.includes(`consumer@${consumerSha}`), "the consumer pin stays named")
  assert.ok(transcript.includes(`dependency@${dependencySha}`), "the dependency main stays named")
  assert.match(transcript, /pins the dependency at that revision/)
  assert.match(transcript, /moved to dependency@/)
})

test("recent tool inputs get a larger budget than older ones, with markers", () => {
  const brief = (label) => `${label} ${"x".repeat(500)} BRIEF-END ${"y".repeat(500)}`
  const calls = Array.from({ length: 6 }, (_, index) => ({
    type: "assistant",
    content: [{ type: "tool", tool: "task", state: { input: { brief: brief(`BRIEF-${index}`) } } }],
  }))
  // A short final message keeps the last call recent without being the newest
  // block the recent-budget calls are measured against.
  const transcript = buildTranscript([...calls, { type: "assistant", content: [{ type: "text", text: "done" }] }])

  // The first (oldest of six) call keeps the 400-character budget: its line
  // is truncated and marked, and the end of its brief is not shown.
  const oldLine = transcript.split("\n").find((line) => line.includes("BRIEF-0"))
  assert.ok(oldLine, "the oldest brief line is present")
  assert.match(oldLine, /BRIEF-0 x+ \[\.\.\. \d+ chars omitted\]/)
  assert.doesNotMatch(oldLine, /BRIEF-END/)
  // The last five calls show the whole ~1050-character brief.
  for (let index = 1; index < 6; index += 1) {
    assert.match(transcript, new RegExp(`BRIEF-${index} x+ BRIEF-END`))
  }
})

test("a recent tool input is truncated at the recent budget, with a marker", () => {
  const brief = `${"a".repeat(2000)} STEP-4 ${"b".repeat(1200)}`
  const transcript = buildTranscript([
    { type: "assistant", content: [{ type: "tool", tool: "task", state: { input: { brief } } }] },
  ])

  assert.match(transcript, /STEP-4/)
  assert.match(transcript, /\[\.\.\. \d+ chars omitted\]/)
  assert.ok(!transcript.includes("b".repeat(1200)), "the recent input does not show in full")
})

test("transcript caps each message (head + tail) before the global cut", () => {
  const body = `${"H".repeat(100)} HEAD-TOKEN ${"x".repeat(2400)} MIDDLE-TOKEN ${"y".repeat(1000)} TAIL-TOKEN`
  const transcript = buildTranscript([
    { type: "user", text: body },
    { type: "assistant", content: [{ type: "text", text: "noted" }] },
  ])

  assert.match(transcript, /HEAD-TOKEN/)
  assert.match(transcript, /TAIL-TOKEN/)
  assert.doesNotMatch(transcript, /MIDDLE-TOKEN/)
  assert.match(transcript, /\[\.\.\. \d+ chars omitted\]/)
})

test("the newest message gets a larger per-message cap", () => {
  // Exactly 3500 characters: the head token sits past the regular 1200-char
  // head but inside the newest 1800-char head; the middle token falls in the
  // omitted range either way.
  const body = `${"x".repeat(1680)}NEWEST-HEAD-TOKEN${"y".repeat(380)}NEWEST-MIDDLE-TOKEN${"z".repeat(1404)}`
  assert.equal(body.length, 3500)
  const transcript = buildTranscript([{ type: "user", text: body }])

  assert.match(transcript, /NEWEST-HEAD-TOKEN/)
  assert.doesNotMatch(transcript, /NEWEST-MIDDLE-TOKEN/)
  assert.match(transcript, /\[\.\.\. 500 chars omitted\]/)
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

test("redactSecrets covers common secret shapes and keeps the key", () => {
  // Secret-looking fixtures are built at runtime so this source file does
  // not itself contain a credential shape the privacy scan would report.
  const dq = String.fromCharCode(34)
  const sq = String.fromCharCode(39)
  const pemBlock = [
    `-----BEGIN RSA PRIVATE${" KEY-----"}`,
    "abc123",
    "def456",
    `-----END RSA PRIVATE${" KEY-----"}`,
    "after",
  ].join("\n")
  const secretCases = [
    "Authorization: Bearer abcdefghij1234567890 rest",
    "authorization=Basic dXNlcjpwYXNzd29yZA== next",
    "curl -H 'Authorization: Bearer sk-live-1234567890abcd'",
    "the token is Bearer abcdefghij1234567890 here",
    "Basic dXNlcjpwYXNzd29yZA==",
    pemBlock,
    "openai sk-1234567890abcdefghij done",
    "anthropic sk-ant-api03-1234567890abcd done",
    `gh ghp_${"1".repeat(20)} done`,
    `gh gho_${"1".repeat(20)} ghu_${"2".repeat(20)}`,
    `gh ghs_${"1".repeat(20)} ghr_${"2".repeat(20)}`,
    `pat github_pat_${"1".repeat(20)}_klm done`,
    `slack xoxb-${"1".repeat(10)}-abcdefghij done`,
    `aws ${"AKIA"}${"IOSFODNN7EXAMPLE"} done`,
    "gcp AIzaSyA1234567890abcdefg done",
    `npm npm_${"1".repeat(20)} done`,
    "jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3AAAA end",
    "url https://user:hunter2pass@db.example.com:5432/app end",
    "password=hunter2pass end",
    "password: hunter2pass end",
    `passwd=${sq}hunter2pass${sq} end`,
    `json {"password": ${dq}hunter2pass${dq}, "user": "sam"}`,
    "secret=abc123secretvalue",
    "token: abc123tokenvalue rest",
    "api_key=abc123apikeyvalue",
    "apikey: abc123apikeyvalue",
    "access_key=abc123accessvalue",
    "private_key=abc123privatevalue",
    "client_secret=abc123clientvalue",
    "MY_API_TOKEN=abc123tokenvalue",
    "DB_PASSWORD=hunter2pass",
    `password=${dq}hunter2pass${dq}`,
    "AWS_SECRET_ACCESS_KEY=abc123accessvalue",
  ]
  for (const input of secretCases) {
    const output = redactSecrets(input)
    assert.match(output, /\[redacted\]/, `expected a redaction in: ${input}`)
    // The key/scheme context survives; only the value is replaced.
    if (/^[A-Za-z_"]*?(password|passwd|token|api_key|apikey|access_key|private_key|client_secret|[A-Z_]*TOKEN|[A-Z_]*PASSWORD)/i.test(input)) {
      assert.match(output, /(password|passwd|token|api_key|apikey|access_key|private_key|client_SECRET|TOKEN|PASSWORD)/i)
    }
  }

  // Specific values are gone, not merely surrounded by a marker.
  assert.equal(redactSecrets("password=hunter2pass end"), "password=[redacted] end")
  assert.equal(
    redactSecrets(`{"api_key": ${dq}abc123apikeyvalue${dq}}`),
    `{"api_key": ${dq}[redacted]${dq}}`,
  )
  assert.equal(
    redactSecrets("https://user:hunter2pass@db.example.com/app"),
    "https://[redacted]@db.example.com/app",
  )
  assert.equal(
    redactSecrets("Authorization: Bearer abcdefghij1234567890"),
    "Authorization: Bearer [redacted]",
  )
  assert.equal(redactSecrets(""), "")
})

test("redactSecrets preserves normal prose and placeholders", () => {
  const preserved = [
    "The token bucket limits requests and passwords must rotate regularly.",
    "token_count=42 password_policy=strict",
    "the password policy requires a token: the docs say so",
    "skippers gonna skip - this is not a key",
    "Bearer bonds are not credentials in this sentence about finance.",
    "token=${OTHER_TOKEN}",
    "token=[redacted]",
  ]
  for (const input of preserved) {
    assert.equal(redactSecrets(input), input)
  }
})

test("transcript redacts secrets in recent tool inputs and output tails", () => {
  const inputSecret = "sk-inputsecret-1234567890"
  const outputSecret = "outputsecretvalue123"
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        {
          type: "tool",
          tool: "bash",
          state: {
            input: { command: `curl -H "Authorization: Bearer ${inputSecret}" https://example.invalid` },
            output: `${"x".repeat(500)} RESULT token=${outputSecret}`,
          },
        },
      ],
    },
  ])

  assert.doesNotMatch(transcript, new RegExp(inputSecret))
  assert.doesNotMatch(transcript, new RegExp(outputSecret))
  assert.match(transcript, /\[tool bash output, tail\]/)
  assert.match(transcript, /\[redacted\]/)
  // Redaction happens before the tail/truncation markers are computed.
  assert.match(transcript, /\[\.\.\. \d+ chars omitted\]/)
})

test("transcript redaction still truncates long recent inputs, with markers", () => {
  const hiddenValue = "longinputsecret123456"
  const transcript = buildTranscript([
    {
      type: "assistant",
      content: [
        {
          type: "tool",
          tool: "task",
          state: { input: { brief: `api_key=${hiddenValue} ${"x".repeat(4000)}` } },
        },
      ],
    },
  ])

  assert.doesNotMatch(transcript, new RegExp(hiddenValue))
  assert.match(transcript, /api_key=\[redacted\]/)
  assert.match(transcript, /\[\.\.\. \d+ chars omitted\]/)
})

test("transcript never shows older tool outputs, redacted or not", () => {
  const hiddenValue = "oldoutputsecret123456"
  const calls = Array.from({ length: 6 }, (_, index) => ({
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "bash",
        state: {
          input: { command: `step ${index}` },
          output: index === 0 ? `OLD-TOKEN=${hiddenValue}` : `output ${index}`,
        },
      },
    ],
  }))
  const transcript = buildTranscript(calls)

  assert.doesNotMatch(transcript, new RegExp(hiddenValue))
  assert.doesNotMatch(transcript, /OLD-TOKEN/)
  assert.match(transcript, /\[tool bash output, tail\] output 5/)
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

test("the pill reports note, checking, reachability, disabled, scope, failure, skip and watching in order", () => {
  // A pending note wins over every status state, including a running check.
  const headsUp = pillFor(
    { line: "Rotate the key before the release.", tag: "Heads up" },
    true,
    false,
    false,
    false,
    true,
    "no-model",
  )
  assert.equal(headsUp?.label, "Heads up \u00b7 Rotate the key before the release.")
  assert.equal(headsUp?.icon, "warning")
  assert.equal(headsUp?.tone, "warning")

  // A running check wins over unreachable, paused, scope, failure and skip.
  assert.equal(
    pillFor(null, true, true, false, false, true, "no-model")?.label,
    "You should know \u00b7 checking\u2026",
  )
  assert.equal(
    pillFor(null, true, true, false, false, true, "no-model")?.title,
    "You should know is reviewing this session",
  )

  // Otherwise the order is reachability, disabled, scope, failure, skip.
  assert.equal(pillFor(null, false, true, false)?.label, "You should know \u00b7 connecting\u2026")
  assert.equal(
    pillFor(null, false, true, false)?.title,
    "You should know is connecting to the server",
  )
  assert.equal(
    pillFor(null, false, false, true, true)?.label,
    "You should know \u00b7 paused",
  )
  assert.equal(
    pillFor(null, false, true, true, false)?.label,
    "You should know \u00b7 out of scope",
  )
  assert.equal(
    pillFor(null, false, true, true, false)?.title,
    "You should know is not watching this project",
  )
  assert.equal(
    pillFor(null, false, true, true, true, true, "no-model")?.label,
    "You should know \u00b7 check failed",
  )
  assert.equal(
    pillFor(null, false, true, true, true, true, "no-model")?.title,
    "The last observer check failed",
  )

  assert.equal(
    pillFor(null, false, true, true, true, false, "no-model")?.label,
    "You should know \u00b7 observer unavailable",
  )
  assert.equal(
    pillFor(null, false, true, true, true, false, "no-model")?.title,
    "The observer has no model available",
  )
  assert.equal(
    pillFor(null, false, true, true, true, false, "no-context")?.label,
    "You should know \u00b7 waiting for context",
  )
  assert.equal(
    pillFor(null, false, true, true, true, false, "no-context")?.title,
    "You should know is waiting for context",
  )

  assert.equal(
    pillFor(null, false, true, true, true, false, "")?.label,
    "You should know \u00b7 watching",
  )
  assert.equal(
    pillFor(null, false, true, true, true, false, "")?.title,
    "You should know is watching this session",
  )
  assert.equal(pillFor(null, false, true, true, true, false, "")?.icon, undefined)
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

// Freshness re-check (#73, narrowed by #95): only later messages count, a
// concrete anchor and a resolution signal must share a block, and only an
// explicit status note may ever drop — a caveat/limitation note always
// delivers, even on an explicit fix/ack signal.
function laterAssistant(text) {
  return { type: "assistant", content: [{ type: "text", text }] }
}

test("stale check: a merged PR resolves a status PR note", () => {
  const note = { line: "PR #77 has not been merged before the release branch is cut.", tag: "Heads up" }
  assert.equal(noteIsStatusNote(note), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("Merged PR #77 into main.")]), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("PR #77 is closed and shipped.")]), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("PR #77 was pushed and checks are green.")]), true)
})

test("stale check: a missing-file status note resolves when the file work completes", () => {
  const note = { line: "The oversized-input guard in lib.js is missing.", tag: "Heads up" }
  assert.equal(noteIsStatusNote(note), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("The lib.js guard is completed.")]), true)
})

test("stale check: a non-status file note never resolves, even on an explicit fix", () => {
  const note = { line: "lib.js does not handle the oversized input yet.", tag: "Heads up" }
  assert.equal(noteIsStatusNote(note), false)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("The lib.js input cap is fixed and tests passed.")]), false)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("lib.js handling completed; checks passed and green.")]), false)
})

test("stale check: a backticked command status note resolves on exit 0 / RESULT PASS", () => {
  const note = { line: "`npm test` has not run for the lib.js changes.", tag: "You should know" }
  assert.equal(noteIsStatusNote(note), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("npm test finished with exit 0.")]), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("`npm test` RESULT PASS.")]), true)
  const toolBlock = {
    type: "assistant",
    content: [
      {
        type: "tool",
        tool: "bash",
        state: { input: { command: "npm test" }, output: "exit 0\nRESULT PASS" },
      },
    ],
  }
  assert.equal(noteLooksResolved(note, [], [toolBlock]), true)
  const resultBlock = {
    type: "assistant",
    content: [{ type: "tool_result", content: "npm test: exit 0, RESULT PASS" }],
  }
  assert.equal(noteLooksResolved(note, [], [resultBlock]), true)
})

test("stale check: a status note resolves when the work started or ran", () => {
  const note = { line: "The verification for #77 never started.", tag: "Heads up" }
  assert.equal(noteIsStatusNote(note), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("The #77 verification started and completed.")]), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("The #77 verification ran.")]), true)
})

test("stale check: a merged PR does not drop a best-effort caveat note", () => {
  const note = {
    line: "Redaction in lib.js is best-effort and not a guarantee.",
    tag: "Heads up",
    explanation: "**Best-effort redaction**\n- Unknown secret shapes can still pass through.",
  }
  assert.equal(noteIsStatusNote(note), false)
  // Merge / green / RESULT PASS alone are not proof the limitation is gone.
  assert.equal(
    noteLooksResolved(note, [], [laterAssistant("PR #88 merged. RESULT PASS, checks green for lib.js.")]),
    false,
  )
  assert.equal(noteLooksResolved(note, [], [laterAssistant("lib.js shipped and the run succeeded.")]), false)
})

test("stale check: a reworded caveat without caveat keywords survives a merge and check-pass", () => {
  // No risk/may/could/best-effort/limitation wording at all: keyword-based
  // detection would call this a plain note, but only a status note may ever
  // drop, so it is protected from a merge, a check-pass and a fix alike.
  const note = {
    line: "Secret redaction in lib.js quietly lets unusual secret shapes through.",
    tag: "Heads up",
    explanation: "**Redaction today**\n- Unusual secret shapes slip past the patterns.",
  }
  assert.equal(noteIsStatusNote(note), false)
  assert.equal(
    noteLooksResolved(note, [], [laterAssistant("PR #88 merged. RESULT PASS, checks green for lib.js.")]),
    false,
  )
  assert.equal(
    noteLooksResolved(note, [], [laterAssistant("lib.js shipped, exit 0, the run completed and succeeded.")]),
    false,
  )
  assert.equal(
    noteLooksResolved(note, [], [laterAssistant("The lib.js redaction gap is fixed; unusual shapes now fail closed.")]),
    false,
    "an explicit fix word must not drop a caveat note (#95)",
  )
})

test("stale check: an explicit fix or acknowledgement never drops a caveat note", () => {
  const note = {
    line: "Redaction in lib.js is best-effort and not a guarantee.",
    tag: "Heads up",
    explanation: "**Best-effort redaction**\n- Unknown secret shapes can still pass through.",
  }
  for (const text of [
    "The lib.js redaction limitation is fixed; unknown shapes now fail closed.",
    "lib.js is no longer best-effort.",
    "The lib.js caveat was acknowledged and documented as resolved.",
    "The exposure in lib.js was mitigated.",
    "The lib.js redaction limitation is resolved and handled.",
  ]) {
    assert.equal(noteLooksResolved(note, [], [laterAssistant(text)]), false, text)
  }
})

test("stale check: still-open and not-fixed later text keeps the note", () => {
  const prNote = { line: "PR #77 has not been merged before the release branch is cut.", tag: "Heads up" }
  assert.equal(noteLooksResolved(prNote, [], [laterAssistant("PR #77 is still open.")]), false)
  assert.equal(noteLooksResolved(prNote, [], [laterAssistant("PR #77 is not merged yet and still pending.")]), false)

  const caveatNote = {
    line: "Redaction in lib.js is best-effort and not a guarantee.",
    tag: "Heads up",
  }
  assert.equal(noteLooksResolved(caveatNote, [], [laterAssistant("lib.js is not fixed yet; it is still best-effort.")]), false)
  assert.equal(noteLooksResolved(caveatNote, [], [laterAssistant("The lib.js fix is blocked and pending.")]), false)
  assert.equal(noteLooksResolved(caveatNote, [], [laterAssistant("lib.js was not addressed; the limitation remains.")]), false)
})

test("stale check: negated resolution phrases with contractions and auxiliaries keep the note", () => {
  const caveatNote = {
    line: "Redaction in lib.js is best-effort and not a guarantee.",
    tag: "Heads up",
  }
  for (const text of [
    "The lib.js redaction limitation hasn't been fixed.",
    "The lib.js redaction limitation isn't fixed.",
    "The lib.js redaction limitation has not been fixed.",
    "The lib.js redaction limitation still not fixed.",
    "The lib.js redaction limitation was never fixed.",
    "The lib.js redaction limitation has not yet been addressed.",
    "The lib.js redaction limitation was not addressed.",
    "The lib.js redaction limitation won't be fixed.",
    "The lib.js redaction limitation cannot be fixed.",
    "The lib.js redaction limitation didn't get fixed.",
  ]) {
    assert.equal(noteLooksResolved(caveatNote, [], [laterAssistant(text)]), false, text)
  }

  const statusNote = { line: "PR #77 has not been merged before the release branch is cut.", tag: "Heads up" }
  assert.equal(noteLooksResolved(statusNote, [], [laterAssistant("PR #77 hasn't been merged.")]), false)
})

test("stale check: an affirmative has-been-fixed later block still delivers a caveat note", () => {
  const caveatNote = {
    line: "Redaction in lib.js is best-effort and not a guarantee.",
    tag: "Heads up",
  }
  assert.equal(
    noteLooksResolved(caveatNote, [], [laterAssistant("The lib.js redaction limitation has been fixed.")]),
    false,
    "caveats always deliver (#95)",
  )
  // A status note with the same later wording still drops.
  const statusNote = { line: "The guard in lib.js is missing.", tag: "Heads up" }
  assert.equal(noteIsStatusNote(statusNote), true)
  assert.equal(
    noteLooksResolved(statusNote, [], [laterAssistant("The lib.js guard has been fixed.")]),
    true,
  )
})

test("stale check: no anchor, no later messages, or unrelated later text delivers", () => {
  const noAnchor = { line: "Rotate the signing key before the release.", tag: "Heads up" }
  assert.equal(
    noteLooksResolved(noAnchor, [], [laterAssistant("The signing key rotation is done and merged.")]),
    false,
  )

  const prNote = { line: "PR #77 has not been merged before the release branch is cut.", tag: "Heads up" }
  assert.equal(noteLooksResolved(prNote, [], []), false)
  assert.equal(noteLooksResolved(prNote, [], undefined), false)
  assert.equal(noteLooksResolved(prNote, [], [laterAssistant("PR #88 merged and lib.js is done.")]), false)
  // A longer PR number is not the anchor.
  assert.equal(noteLooksResolved(prNote, [], [laterAssistant("PR #777 merged.")]), false)
  // Resolution in the snapshot itself does not count: only later messages do.
  assert.equal(
    noteLooksResolved(prNote, [laterAssistant("Merged PR #77 into main.")], [laterAssistant("Picked up the review thread.")]),
    false,
  )
})

test("stale check: anchor and signal must share one later block, multiple anchors allowed", () => {
  const note = {
    line: "PR #77 touches lib.js, and `npm test` has not run for it.",
    tag: "Heads up",
  }
  // Any one anchor in a block with a signal is enough.
  assert.equal(noteLooksResolved(note, [], [laterAssistant("lib.js handling is completed.")]), true)
  assert.equal(noteLooksResolved(note, [], [laterAssistant("Merged PR #77.")]), true)
  // Anchor in one block and a signal in another block is not enough.
  assert.equal(
    noteLooksResolved(note, [], [
      laterAssistant("Noted PR #77 in passing."),
      laterAssistant("Everything else is done."),
    ]),
    false,
  )
})

test("stale check: only an explicit status claim is allowlisted for merge/pass signals", () => {
  for (const line of [
    "PR #77 is not merged.",
    "PR #77 has not been merged yet.",
    "The verification for #77 never started.",
    "The guard in lib.js is missing.",
    "The branch for #77 was not pushed.",
    "`npm test` has not run for lib.js.",
    "Review of PR #77 is still pending.",
    "PR #77 hasn't been closed.",
  ]) {
    assert.equal(noteIsStatusNote({ line }), true, line)
  }
  for (const line of [
    "This tradeoff in lib.js may cost more than it saves.",
    "The cache in lib.js could hide a risk.",
    "Redaction in lib.js is best-effort and not a guarantee.",
    "Secret redaction in lib.js quietly lets unusual secret shapes through.",
    "Run `npm test` so lib.js changes are verified.",
    "lib.js does not handle the oversized input yet.",
    "PR #77 is still open.",
  ]) {
    assert.equal(noteIsStatusNote({ line }), false, line)
  }
  assert.equal(noteIsStatusNote(null), false)
  assert.equal(noteLooksResolved(null, [], [laterAssistant("lib.js fixed")]), false)
})
