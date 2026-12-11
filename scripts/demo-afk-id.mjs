// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end AFK note-id demo (#76, #127, #135): an AFK-delivered note gets
// a short generation-tagged id (`n1-<generation>`, `n2-<generation>`, ...)
// in the prompt; the triage tools resolve the id to the mapped line/tag
// (mark-known by id, feedback by id), the line fallback still works, an
// unknown id records nothing, and the prompt wording follows presence —
// away wording with no recent presence, present wording (confirm before
// destructive or irreversible actions) with a recent user message. Each
// issued id is also persisted to a bounded shared map in plugin storage
// holding only a SHA-256 hash key of the normalized line — no note text —
// and the line is recorded in `seen` and persisted before the prompt, so
// after a simulated restart a pre-restart id whose line is still in `seen`
// resolves to its original line (never aliasing the new note that reuses
// its sequence number), and a second live instance sharing the storage
// resolves ids the first instance issued — and the other way round. A
// legacy 0.17.1 map entry still holding a `line` is migrated on the first
// read after upgrade: the line is replaced by its hash key and the map is
// rewritten sanitized, so the old text leaves shared storage; the migrated
// id then resolves only through `seen`.

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"
import { noteKey } from "../lib.js"

// Mirrors the server-side AFK id-map key (#135) for assertions only; the
// demo imports it from `node:crypto`, the browser bundle never does.
function afkKey(line) {
  return createHash("sha256").update(noteKey(line)).digest("hex")
}

const SESSION = "ses_afk_id_demo"
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-afk-id-demo-"))
const previousStateHome = process.env.XDG_STATE_HOME

const LINES = [
  "Rotate the signing key before the release cutover.",
  "The release artifact is written before the test gate runs.",
  "The cache write costs more than a normal read in this session.",
  "The test fixtures are shared between the two suites and can race.",
  "The migration starts before the backup snapshot finishes.",
  "The retry budget is shared across both workers in this run.",
]

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function memoryStorage() {
  const values = new Map()
  return {
    values,
    async get(key) {
      return values.has(key) ? clone(values.get(key)) : undefined
    },
    async set(key, value) {
      values.set(key, clone(value))
    },
    async remove(key) {
      values.delete(key)
    },
    async scan({ prefix = "", after, limit = 100 }) {
      const keys = [...values.keys()].filter((key) => key.startsWith(prefix)).sort()
      const found = after === undefined ? 0 : keys.findIndex((key) => key > after)
      const start = found < 0 ? keys.length : found
      const page = keys.slice(start, start + limit)
      const next = start + page.length < keys.length ? page[page.length - 1] : undefined
      return {
        entries: page.map((key) => ({ key, value: clone(values.get(key)) })),
        ...(next ? { next } : {}),
      }
    },
  }
}

function channel() {
  const waiters = []
  let closed = false
  return {
    close() {
      closed = true
      while (waiters.length) waiters.shift()({ done: true })
    },
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        const next = await new Promise((resolve) => waiters.push(resolve))
        if (next?.done) return
        yield next
      }
    },
  }
}

function assistantMessages(count) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant",
    content: [{ type: "text", text: `finished step ${index + 1}` }],
  }))
}

function rawNote(line) {
  return [`learn: ${line}`, "tag: Heads up", "explain:", "**Title**", "- Detail."].join("\n")
}

let currentMessages = assistantMessages(8)
let scenarioIndex = 0
let totalGenerateCalls = 0
const commands = new Map()
const settingsCards = []
const prompts = []
const state = { rpc: undefined, tools: {}, generateCalls: 0 }
const storage = memoryStorage()

const ctx = {
  app: { name: "OpenCode", version: "demo", channel: "afk-id-demo" },
  options: { mobileForms: false, every: 2, minMessages: 2 },
  location: { directory: "/work/app" },
  storage,
  session: {
    async hook() {
      return { async dispose() {} }
    },
    async get({ sessionID }) {
      return { data: { id: sessionID, location: { directory: "/work/app" } } }
    },
    async context() {
      return { data: currentMessages }
    },
    async synthetic(input) {
      settingsCards.push(clone(input))
      return { id: `item_${settingsCards.length}` }
    },
    async prompt(input) {
      prompts.push(clone(input))
      return { id: `message_${prompts.length}` }
    },
  },
  model: {
    async default() {
      return { providerID: "demo", id: "model" }
    },
  },
  experimental: {
    generate: {
      text: async () => {
        state.generateCalls += 1
        totalGenerateCalls += 1
        const line = LINES[scenarioIndex]
        assert.ok(line, "one side call per scenario")
        return rawNote(line)
      },
    },
  },
  event: {
    subscribe({ signal }) {
      const events = channel()
      if (signal) signal.addEventListener("abort", () => events.close(), { once: true })
      return events
    },
  },
  tool: {
    async transform(callback) {
      callback({
        add(definition) {
          state.tools[definition.name] = definition
        },
      })
      return {}
    },
  },
  command: {
    async transform(callback) {
      callback({
        add(definition) {
          commands.set(definition.name, definition)
        },
      })
      return { async dispose() {} }
    },
    async list() {
      return {
        location: { directory: "/work/app" },
        data: [...commands.values()].map(({ name }) => ({ name })),
      }
    },
  },
  rpc: {
    async register(_definition, implementation) {
      state.rpc = implementation
      return {}
    },
  },
}

// A second live instance over the same storage: its own tools, prompts and
// in-memory registry generation, but the shared storage map. It must resolve
// ids the first instance issued from the persisted map alone.
function makeSecondInstance() {
  const secondCommands = new Map()
  const secondCards = []
  const secondPrompts = []
  const secondState = { rpc: undefined, tools: {} }
  const secondCtx = {
    app: { name: "OpenCode", version: "demo", channel: "afk-id-demo-b" },
    options: { mobileForms: false, every: 2, minMessages: 2 },
    location: { directory: "/work/app" },
    storage,
    session: {
      async hook() {
        return { async dispose() {} }
      },
      async get({ sessionID }) {
        return { data: { id: sessionID, location: { directory: "/work/app" } } }
      },
      async context() {
        return { data: currentMessages }
      },
      async synthetic(input) {
        secondCards.push(clone(input))
        return { id: `item_b_${secondCards.length}` }
      },
      async prompt(input) {
        secondPrompts.push(clone(input))
        return { id: `message_b_${secondPrompts.length}` }
      },
    },
    model: {
      async default() {
        return { providerID: "demo", id: "model" }
      },
    },
    experimental: {
      generate: {
        text: async () => {
          totalGenerateCalls += 1
          const line = LINES[scenarioIndex]
          assert.ok(line, "one side call per scenario")
          return rawNote(line)
        },
      },
    },
    event: {
      subscribe({ signal }) {
        const events = channel()
        if (signal) signal.addEventListener("abort", () => events.close(), { once: true })
        return events
      },
    },
    tool: {
      async transform(callback) {
        callback({
          add(definition) {
            secondState.tools[definition.name] = definition
          },
        })
        return {}
      },
    },
    command: {
      async transform(callback) {
        callback({
          add(definition) {
            secondCommands.set(definition.name, definition)
          },
        })
        return { async dispose() {} }
      },
      async list() {
        return {
          location: { directory: "/work/app" },
          data: [...secondCommands.values()].map(({ name }) => ({ name })),
        }
      },
    },
    rpc: {
      async register(_definition, implementation) {
        secondState.rpc = implementation
        return {}
      },
    },
  }
  async function secondCommand(text) {
    const ysk = secondCommands.get("ysk")
    assert.ok(ysk, "the second instance must list the /ysk command")
    await ysk.execute({ sessionID: SESSION, prompt: { text }, delivery: "queue" })
    return secondCards.at(-1)
  }
  return { ctx: secondCtx, state: secondState, prompts: secondPrompts, command: secondCommand }
}

async function command(text) {
  const ysk = commands.get("ysk")
  assert.ok(ysk, "the host must list the /ysk command")
  await ysk.execute({ sessionID: SESSION, prompt: { text }, delivery: "queue" })
  return settingsCards.at(-1)
}

function storedState() {
  return storage.values.get("state") ?? {}
}

function noteIdOf(promptText) {
  const match = promptText.match(/note id: (n\d+-[a-z0-9]+)/)
  assert.ok(match, "the AFK prompt must carry a generation-tagged note id")
  return match[1]
}

function generationOf(id) {
  return id.slice(id.indexOf("-") + 1)
}

let teardown
let teardownSecond
try {
  process.env.XDG_STATE_HOME = STATE_HOME
  teardown = await plugin.setup(ctx)
  const check = state.tools.you_should_know_check
  const markKnown = state.tools.you_should_know_mark_known
  const feedback = state.tools.you_should_know_feedback
  assert.ok(check && markKnown && feedback, "the check and triage tools are registered")
  assert.equal(markKnown.input.properties.id.type, "string")
  assert.equal(feedback.input.properties.id.type, "string")
  assert.deepEqual(feedback.input.required, ["verdict"])

  const change = await command("afk on")
  assert.equal(change.text, "afk on (override).")

  // 1. Away: untimestamped assistant-only history and no presence heartbeat,
  // so the prompt keeps the away wording and carries the first id.
  currentMessages = assistantMessages(8)
  await check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(prompts.length, 1)
  const awayPrompt = prompts[0].text
  const awayId = noteIdOf(awayPrompt)
  assert.match(awayId, /^n1-[a-z0-9]+$/)
  assert.match(awayPrompt, /^note id: n1-[a-z0-9]+$/m)
  assert.match(awayPrompt, /do not wait for me/)
  assert.match(awayPrompt, /distinctive part of the line/)
  assert.match(awayPrompt, /do not need to reproduce typographic punctuation exactly/)
  console.log(`away prompt: note id: ${awayId}; away wording kept`)

  // Mark-known by id alone (no line) resolves the mapped line.
  const knownResult = await markKnown.execute({ id: awayId }, { sessionID: SESSION })
  assert.match(knownResult.content, /Noted as known: Rotate the signing key/)
  assert.ok((storedState().known ?? []).includes(LINES[0]), "mark-known by id stores the mapped line")
  assert.equal((storedState().seen ?? []).includes(LINES[0]), false, "mark-known by id clears seen")
  console.log(`mark-known by id: ${knownResult.content}`)

  // 2. Present: a user message moments ago drops the away wording, asks for
  // confirmation before destructive or irreversible actions, and carries the
  // next per-session id.
  currentMessages = [
    ...assistantMessages(8),
    { type: "user", text: "Please continue with the release.", time: { created: Date.now() } },
  ]
  await check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(prompts.length, 2)
  const presentPrompt = prompts[1].text
  const presentId = noteIdOf(presentPrompt)
  assert.match(presentId, /^n2-[a-z0-9]+$/)
  assert.equal(generationOf(presentId), generationOf(awayId), "one registry lifetime, one generation")
  assert.doesNotMatch(presentPrompt, /do not wait for me/i)
  assert.doesNotMatch(presentPrompt, /they are away/i)
  assert.match(presentPrompt, /person appears to be present/)
  assert.match(presentPrompt, /destructive or irreversible/)
  assert.match(presentPrompt, /confirm/)
  console.log(`present prompt: note id: ${presentId}; person present, confirm first`)

  // Feedback by id alone keeps the mapped tag (Heads up) in the example.
  const usefulResult = await feedback.execute({ id: presentId, verdict: "useful" }, { sessionID: SESSION })
  assert.match(usefulResult.content, /Recorded useful: The release artifact/)
  const firstUseful = (storedState().feedback ?? []).filter((entry) => entry.verdict === "useful")
  assert.ok(
    firstUseful.some((entry) => entry.text === `Heads up: ${LINES[1]}`),
    "feedback by id preserves the mapped tag",
  )
  console.log(`feedback by id: useful example kept as "Heads up: ${LINES[1]}"`)

  // 3. Away again: the line fallback does not need the id (or exact punctuation).
  currentMessages = assistantMessages(8)
  await check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(prompts.length, 3)
  const fallbackPrompt = prompts[2].text
  assert.match(noteIdOf(fallbackPrompt), /^n3-[a-z0-9]+$/)
  assert.match(fallbackPrompt, /do not wait for me/)
  const distinctivePart = "cache write costs more"
  const fallbackResult = await feedback.execute(
    { line: distinctivePart, verdict: "not_useful", tag: "Heads up" },
    { sessionID: SESSION },
  )
  assert.match(fallbackResult.content, /Recorded not_useful: cache write costs more/)
  assert.ok(
    (storedState().feedback ?? []).some(
      (entry) => entry.verdict === "not_useful" && entry.text.includes(distinctivePart),
    ),
    "feedback by distinctive line part records the verdict",
  )
  console.log(`line fallback: not_useful recorded for distinctive part "${distinctivePart}"`)

  // 4. An unknown id is refused by both tools and records nothing; a call with
  // neither id nor line is refused the same way.
  const knownBefore = clone(storedState().known ?? [])
  const feedbackBefore = clone(storedState().feedback ?? [])
  for (const refused of [
    await markKnown.execute({ id: "n999" }, { sessionID: SESSION }),
    await feedback.execute({ id: "n999", verdict: "useful" }, { sessionID: SESSION }),
  ]) {
    assert.match(refused.content, /Unknown note id "n999"/)
    assert.match(refused.content, /nothing was recorded/)
  }
  const neither = await markKnown.execute({}, { sessionID: SESSION })
  assert.match(neither.content, /Nothing to record/)
  assert.deepEqual(storedState().known ?? [], knownBefore)
  assert.deepEqual(storedState().feedback ?? [], feedbackBefore)
  console.log("unknown id: refused by both tools, known/feedback unchanged")

  // 5. Restart: a fresh plugin setup against the same storage starts a new
  // registry generation. The new note reuses the n1 sequence number under the
  // new generation, while a pre-restart id whose line is still in `seen`
  // still resolves — through the persisted hash map — to its own original
  // line, never to the new note.
  await teardown()
  teardown = await plugin.setup(ctx)
  const restartedChange = await command("afk on")
  assert.equal(restartedChange.text, "afk on (override).")
  currentMessages = assistantMessages(8)
  await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(prompts.length, 4)
  const restartedId = noteIdOf(prompts[3].text)
  assert.match(restartedId, /^n1-[a-z0-9]+$/, "the sequence restarts, the generation does not")
  assert.notEqual(generationOf(restartedId), generationOf(awayId))
  // The away id's line left `seen` when it was marked known in step 1, so
  // after the restart the persisted (seen-only, #135) path refuses it and
  // records nothing — the line fallback remains for that case. The present
  // id below is still in `seen`, so it still resolves after the restart.
  const knownBeforeOld = clone(storedState().known ?? [])
  const oldAfterRestart = await state.tools.you_should_know_feedback.execute(
    { id: awayId, verdict: "useful" },
    { sessionID: SESSION },
  )
  assert.match(oldAfterRestart.content, new RegExp(`Unknown note id "${awayId.replace("-", "\\-")}"`))
  assert.match(oldAfterRestart.content, /nothing was recorded/)
  assert.deepEqual(storedState().known ?? [], knownBeforeOld)
  const presentAfterRestart = await state.tools.you_should_know_feedback.execute(
    { id: presentId, verdict: "known_useful" },
    { sessionID: SESSION },
  )
  assert.match(presentAfterRestart.content, /Recorded known_useful: The release artifact/)
  assert.ok((storedState().known ?? []).includes(LINES[1]), "known_useful by pre-restart id marks its line known")
  assert.ok(
    (storedState().feedback ?? []).some(
      (entry) => entry.verdict === "useful" && entry.text === `Heads up: ${LINES[1]}`,
    ),
    "known_useful by pre-restart id keeps its mapped tag",
  )
  const restartedFeedback = await state.tools.you_should_know_feedback.execute(
    { id: restartedId, verdict: "useful" },
    { sessionID: SESSION },
  )
  assert.match(restartedFeedback.content, /Recorded useful: The test fixtures/)
  assert.ok(
    (storedState().feedback ?? []).some(
      (entry) => entry.verdict === "useful" && entry.text === `Heads up: ${LINES[3]}`,
    ),
    "the new generation's id resolves to the new line with its tag",
  )
  console.log(
    `restart: present id ${presentId} (still in seen) resolves its original line; away id ${awayId} (line marked known) refused, nothing recorded; new id ${restartedId} resolves the new note, no aliasing`,
  )

  // 6. Two live instances sharing one storage: each resolves the other's ids
  // from the persisted map, and neither write drops the other's entry.
  const second = makeSecondInstance()
  teardownSecond = await plugin.setup(second.ctx)
  const secondChange = await second.command("afk on")
  assert.equal(secondChange.text, "afk on (override).")
  currentMessages = assistantMessages(8)
  await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(prompts.length, 5)
  const fromFirst = noteIdOf(prompts[4].text)
  const viaSecond = await second.state.tools.you_should_know_feedback.execute(
    { id: fromFirst, verdict: "known_useful" },
    { sessionID: SESSION },
  )
  assert.match(viaSecond.content, /Recorded known_useful: The migration starts/)
  assert.ok((storedState().known ?? []).includes(LINES[4]), "the second instance resolves the first instance's id")
  await second.state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(second.prompts.length, 1)
  const fromSecond = noteIdOf(second.prompts[0].text)
  assert.notEqual(generationOf(fromSecond), generationOf(fromFirst), "each instance issues under its own generation")
  const viaFirst = await state.tools.you_should_know_mark_known.execute({ id: fromSecond }, { sessionID: SESSION })
  assert.match(viaFirst.content, /Noted as known: The retry budget/)
  assert.ok((storedState().known ?? []).includes(LINES[5]), "the first instance resolves the second instance's id")
  console.log(
    `cross-instance: second instance resolved ${fromFirst}; first instance resolved ${fromSecond}`,
  )

  // 7. Legacy upgrade migration (#135): seed old-format 0.17.1 entries that
  // still hold note text, one with its line in `seen` and one without. The
  // first read after upgrade rewrites the whole map sanitized — hash keys
  // only, lines dropped — even though no new id is issued here. The migrated
  // id in `seen` resolves with its stored tag; the migrated id whose line
  // is absent from `seen` is refused and records nothing.
  const LEGACY_LINE = "Legacy upgrade distinctive otter line must vanish."
  const LEGACY_PRUNED_LINE = "Legacy pruned badger line absent from seen."
  const legacyId = "n99-glegacy"
  const legacyPrunedId = "n100-glegacy"
  storage.values.get("afk-note-ids").entries.push(
    { id: legacyId, sessionID: SESSION, line: LEGACY_LINE, tag: "Heads up", at: Date.now() },
    { id: legacyPrunedId, sessionID: SESSION, line: LEGACY_PRUNED_LINE, tag: "Heads up", at: Date.now() + 1 },
  )
  storedState().seen = [...(storedState().seen ?? []), LEGACY_LINE]
  const legacyResult = await state.tools.you_should_know_feedback.execute(
    { id: legacyId, verdict: "useful" },
    { sessionID: SESSION },
  )
  assert.match(legacyResult.content, /Recorded useful: Legacy upgrade distinctive otter line/)
  assert.ok(
    (storedState().feedback ?? []).some(
      (entry) => entry.verdict === "useful" && entry.text === `Heads up: ${LEGACY_LINE}`,
    ),
    "the migrated legacy id resolves through seen with its stored tag",
  )
  const knownBeforeLegacyPruned = clone(storedState().known ?? [])
  const legacyPrunedResult = await state.tools.you_should_know_mark_known.execute(
    { id: legacyPrunedId },
    { sessionID: SESSION },
  )
  assert.match(legacyPrunedResult.content, new RegExp(`Unknown note id "${legacyPrunedId.replace("-", "\\-")}"`))
  assert.match(legacyPrunedResult.content, /nothing was recorded/)
  assert.deepEqual(storedState().known ?? [], knownBeforeLegacyPruned)
  console.log(
    `legacy migration: ${legacyId} resolves via seen with tag kept; ${legacyPrunedId} (line absent from seen) refused, nothing recorded`,
  )

  // Issued ids are persisted as a bounded shared map: exact entries with the
  // session, hash key, tag and issue time — and no note text anywhere in the
  // serialized map, including the migrated legacy entries.
  const entries = storage.values.get("afk-note-ids")?.entries ?? []
  assert.ok(entries.length <= 200, "the persisted id map is bounded")
  const serializedMap = JSON.stringify(storage.values.get("afk-note-ids"))
  for (const line of [...LINES, LEGACY_LINE, LEGACY_PRUNED_LINE]) {
    assert.equal(serializedMap.includes(line), false, "the serialized id map contains no note text")
  }
  for (const [id, line] of [
    [awayId, LINES[0]],
    [presentId, LINES[1]],
    [restartedId, LINES[3]],
    [fromFirst, LINES[4]],
    [fromSecond, LINES[5]],
    [legacyId, LEGACY_LINE],
    [legacyPrunedId, LEGACY_PRUNED_LINE],
  ]) {
    const entry = entries.find((item) => item.id === id)
    assert.ok(entry, `the persisted map carries ${id}`)
    assert.deepEqual(
      Object.keys(entry).sort(),
      ["at", "id", "key", "sessionID", "tag"],
      `the persisted entry for ${id} holds only id/sessionID/key/tag/at`,
    )
    assert.equal(entry.sessionID, SESSION)
    assert.equal(entry.key, afkKey(line), `the persisted key for ${id} is the hash of its normalized line`)
    assert.equal(entry.tag, "Heads up")
    assert.equal(typeof entry.at, "number")
  }
  console.log(
    `ids persisted: shared afk-note-ids map holds ${entries.length} bounded hash-only entries, no note text; legacy lines migrated out`,
  )

  assert.equal(totalGenerateCalls, 6, "one side call per scenario, no extra model call")
  console.log("RESULT afk-id ok")
} finally {
  if (teardownSecond) await teardownSecond()
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
