// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end freshness demo (#73): messages that arrive while the side call
// runs are re-read before delivery. Shows a fresh note delivered, a status
// note ("PR #77 has not been merged") dropped on "Merged PR #...", a
// "still open" note delivered, a reworded caveat note with no caveat keywords
// surviving a merge and check-pass, the same kind of note dropped on an
// explicit fix, and the visible `/ysk memory` stale list plus reset. The rule
// is caveat-safe by default, not keyword-based: only an explicit status note
// may drop on a merge/check-pass signal. The freshness check is a
// deterministic heuristic, not a model call.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"

const SESSION = "ses_stale_demo"
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-stale-demo-"))
const previousStateHome = process.env.XDG_STATE_HOME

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

function laterText(text) {
  return { type: "assistant", content: [{ type: "text", text }] }
}

function rawNote(line, explanation = "- Detail.") {
  return [`learn: ${line}`, "tag: Heads up", "explain:", "**Title**", explanation].join("\n")
}

// Each scenario: the side model returns `raw` after `later` arrives.
const SCENARIOS = [
  {
    name: "fresh",
    line: "PR #90 has not been merged before the release branch is cut.",
    later: "Picked up a review comment on the thread.",
    delivered: true,
  },
  {
    name: "stale",
    line: "PR #77 has not been merged before the release branch is cut.",
    later: "Merged PR #77 into main.",
    delivered: false,
  },
  {
    name: "still-open",
    line: "PR #88 has not been merged before the release branch is cut.",
    later: "PR #88 is still open.",
    delivered: true,
  },
  {
    name: "reworded-caveat-merge",
    line: "Secret redaction in lib.js quietly lets unusual secret shapes through.",
    explanation: "**Redaction today**\n- Unusual secret shapes slip past the patterns.",
    later: "PR #88 merged. RESULT PASS, checks green for lib.js.",
    delivered: true,
  },
  {
    name: "reworded-caveat-fix",
    line: "The secret filter in lib.js quietly lets unusual secret shapes through.",
    explanation: "**Redaction today**\n- Unusual secret shapes slip past the patterns.",
    later: "The lib.js redaction gap is fixed.",
    delivered: false,
  },
]

let currentMessages = assistantMessages(8)
let scenarioIndex = 0
const commands = new Map()
const noteCards = []
const settingsCards = []
const state = { rpc: undefined, tools: {}, generateCalls: 0 }
const storage = memoryStorage()

const ctx = {
  app: { name: "OpenCode", version: "demo", channel: "stale-demo" },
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
    async prompt() {
      throw new Error("the demo must not prompt the main agent")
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
        const scenario = SCENARIOS[scenarioIndex]
        assert.ok(scenario, "one side call per scenario")
        currentMessages.push(laterText(scenario.later))
        return rawNote(scenario.line, scenario.explanation)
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

function memoryLine(card, prefix) {
  return card.text.split("\n").find((item) => item.startsWith(prefix)) ?? ""
}

let teardown
try {
  process.env.XDG_STATE_HOME = STATE_HOME
  teardown = await plugin.setup(ctx)
  const check = state.tools.you_should_know_check
  assert.ok(check, "the check tool is registered")

  const deliveredLines = []
  for (const scenario of SCENARIOS) {
    currentMessages = assistantMessages(8)
    const notesBefore = noteCards.length
    const result = await check.execute({}, { sessionID: SESSION })
    scenarioIndex += 1
    if (scenario.delivered) {
      assert.equal(noteCards.length, notesBefore + 1, `${scenario.name} must deliver`)
      assert.equal(noteCards.at(-1).metadata.line, scenario.line)
      assert.match(result.content, new RegExp(scenario.line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      deliveredLines.push(scenario.line)
      console.log(`${scenario.name}: delivered -> ${scenario.line}`)
    } else {
      assert.equal(noteCards.length, notesBefore, `${scenario.name} must not deliver`)
      assert.equal(result.content, "Nothing cleared the bar right now.")
      console.log(`${scenario.name}: dropped -> ${scenario.line}`)
    }
  }

  assert.equal(state.generateCalls, SCENARIOS.length, "no second model call for the freshness check")
  const stored = storage.values.get("state")
  assert.equal(stored?.staleDropped, 2, "two notes dropped as stale")
  assert.deepEqual(
    (stored?.staleDroppedNotes ?? []).map((entry) => entry.line),
    [SCENARIOS[1].line, SCENARIOS[4].line],
  )
  assert.deepEqual(stored?.seen, deliveredLines, "only delivered notes enter seen")

  const memory = await command("memory")
  assert.match(memory.text, /^stale dropped: 2$/m)
  assert.match(memory.text, /- Heads up: PR #77 has not been merged/)
  assert.match(memory.text, /- Heads up: The secret filter in lib\.js quietly lets/)
  assert.equal(memory.text.includes(SCENARIOS[0].line), false, "delivered notes are not listed as stale")
  console.log(
    `memory: /ysk memory -> ${memoryLine(memory, "stale dropped:")}, notes=${(stored?.staleDroppedNotes ?? []).length}`,
  )

  const reset = await command("reset memory")
  assert.equal(
    reset.text,
    "Memory cleared: useful and dismissed are empty and stale dropped notes are cleared; known and seen are unchanged.",
  )
  const after = await command("memory")
  assert.match(after.text, /^stale dropped: 0$/m)
  assert.equal(after.text.includes("stale dropped notes:"), false, "reset clears the stale list")
  assert.match(after.text, /^seen: 3$/m)
  assert.equal(storage.values.get("state")?.staleDropped, 0)
  assert.deepEqual(storage.values.get("state")?.staleDroppedNotes, [])
  assert.deepEqual(storage.values.get("state")?.seen, deliveredLines, "seen survives the reset")
  console.log(`reset: stale dropped cleared, seen kept -> ${memoryLine(after, "seen:")}`)
  console.log("RESULT stale ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
