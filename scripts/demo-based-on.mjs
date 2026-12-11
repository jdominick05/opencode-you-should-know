// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end note-basis demo (#74): `callSideModel` captures the newest
// message timestamp from the transcript snapshot and attaches it to the
// note as `basedOnAt`. Shows the basis line in the synthetic note (and its
// metadata), in the AFK prompt, and a note whose snapshot carried no
// timestamp delivered with no basis line at all — nothing is invented.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"
import { formatNoteBasis } from "../lib.js"

const SESSION = "ses_based_on_demo"
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-based-on-demo-"))
const previousStateHome = process.env.XDG_STATE_HOME

const FIRST = Date.UTC(2026, 11, 11, 0, 30, 0)
const SECOND = Date.UTC(2026, 11, 11, 1, 15, 0)
const FIRST_BASIS = "Based on the session up to 2026-12-11T00:30:00.000Z"
const SECOND_BASIS = "Based on the session up to 2026-12-11T01:15:00.000Z"

assert.equal(formatNoteBasis({ basedOnAt: FIRST }), FIRST_BASIS)
assert.equal(formatNoteBasis({}), "")
assert.equal(formatNoteBasis({ basedOnAt: Number.NaN }), "")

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

function assistantMessages(count, newest) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant",
    content: [{ type: "text", text: `finished step ${index + 1}` }],
    ...(newest === undefined ? {} : { time: { created: newest - (count - 1 - index) * 60_000 } }),
  }))
}

function rawNote(line) {
  return [`learn: ${line}`, "tag: Heads up", "explain:", "**Title**", "- Detail."].join("\n")
}

const LINES = [
  "The release artifact is written before the test gate runs.",
  "The signing key rotation is scheduled after the release cutover.",
  "The cache write costs more than a normal read in this session.",
]

let currentMessages = assistantMessages(8, FIRST)
let scenarioIndex = 0
const commands = new Map()
const noteCards = []
const settingsCards = []
const prompts = []
const state = { rpc: undefined, tools: {}, generateCalls: 0 }
const storage = memoryStorage()

const ctx = {
  app: { name: "OpenCode", version: "demo", channel: "based-on-demo" },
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
      if (input.metadata?.kind === "settings") settingsCards.push(clone(input))
      else noteCards.push(clone(input))
      return { id: `item_${noteCards.length + settingsCards.length}` }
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

async function command(text) {
  const ysk = commands.get("ysk")
  assert.ok(ysk, "the host must list the /ysk command")
  await ysk.execute({ sessionID: SESSION, prompt: { text }, delivery: "queue" })
  return settingsCards.at(-1)
}

let teardown
try {
  process.env.XDG_STATE_HOME = STATE_HOME
  teardown = await plugin.setup(ctx)
  const check = state.tools.you_should_know_check
  assert.ok(check, "the check tool is registered")

  // 1. Synthetic note: the basis comes from the snapshot's newest message.
  currentMessages = assistantMessages(8, FIRST)
  const synthetic = await check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(noteCards.length, 1)
  assert.equal(noteCards[0].metadata.line, LINES[0])
  assert.equal(noteCards[0].metadata.basedOnAt, FIRST)
  assert.ok(noteCards[0].text.includes(FIRST_BASIS), "the synthetic note carries the basis line")
  assert.ok(synthetic.content.includes(FIRST_BASIS), "the check result carries the basis line")
  console.log(`synthetic: ${FIRST_BASIS} (metadata basedOnAt=${noteCards[0].metadata.basedOnAt})`)

  // 2. AFK prompt: the same basis line reaches the main agent.
  const change = await command("afk on")
  assert.equal(change.text, "afk on (override).")
  currentMessages = assistantMessages(8, SECOND)
  const afk = await check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionID, SESSION)
  assert.ok(prompts[0].text.includes(SECOND_BASIS), "the AFK prompt carries the basis line")
  assert.equal(noteCards.length, 1, "AFK creates no synthetic note")
  assert.ok(afk.content.includes(SECOND_BASIS))
  console.log(`afk prompt: ${SECOND_BASIS}`)

  // 3. No timestamp in the snapshot: no basis line, nothing invented.
  const reset = await command("reset afk")
  assert.equal(reset.text, "afk reset to config: off.")
  currentMessages = assistantMessages(8)
  const plain = await check.execute({}, { sessionID: SESSION })
  scenarioIndex += 1
  assert.equal(noteCards.length, 2)
  assert.equal(noteCards[1].metadata.line, LINES[2])
  assert.equal("basedOnAt" in noteCards[1].metadata, false, "no basedOnAt without a timestamp")
  assert.equal(noteCards[1].text.includes("Based on the session up to"), false)
  assert.equal(plain.content.includes("Based on the session up to"), false)
  console.log("no timestamp: synthetic note delivered with no basis line")

  assert.equal(state.generateCalls, 3, "one side call per scenario, no extra model call")
  console.log("RESULT based-on ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
