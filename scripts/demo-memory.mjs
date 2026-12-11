// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end feedback-memory demo: record one useful and one not-useful
// example, prove both reach the observer prompt, then show `/ysk memory` and
// `/ysk reset memory` without clearing known topics.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"

const SESSION = "ses_memory_demo"
const USEFUL_LINE = "The release script writes the artifact before the test gate."
const DISMISSED_LINE = "The folder layout is worth a whole note."
const KNOWN_LINE = "Deployments need the maintenance window."
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-memory-demo-"))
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

async function until(predicate, label) {
  for (let index = 0; index < 200; index++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

const commands = new Map()
const cards = []
const prompts = []
const messages = Array.from({ length: 8 }, (_, index) => ({
  type: "assistant",
  content: [{ type: "text", text: `finished step ${index + 1}` }],
}))
const storage = memoryStorage()
const state = { rpc: undefined, tools: {}, generateCalls: 0 }

const ctx = {
  app: { name: "OpenCode", version: "demo", channel: "memory-demo" },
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
      return { data: messages }
    },
    async synthetic(input) {
      cards.push(clone(input))
      return { id: `item_${cards.length}` }
    },
    async prompt() {
      return { id: "message_1" }
    },
  },
  model: {
    async default() {
      return { providerID: "demo", id: "model" }
    },
  },
  experimental: {
    generate: {
      text: async (input) => {
        prompts.push(String(input.prompt ?? ""))
        state.generateCalls += 1
        return "learn: none"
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
        data: [...commands.values()].map(({ name, description }) => ({ name, description })),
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
  return cards.at(-1)
}

function line(card, prefix) {
  return card.text.split("\n").find((item) => item.startsWith(prefix)) ?? ""
}

function section(prompt, heading) {
  const start = prompt.indexOf(heading)
  if (start < 0) return ""
  const rest = prompt.slice(start + heading.length)
  return rest.split("\n\n")[0].trim()
}

let teardown
try {
  process.env.XDG_STATE_HOME = STATE_HOME
  teardown = await plugin.setup(ctx)

  const feedback = state.tools.you_should_know_feedback
  assert.ok(feedback, "the feedback tool is registered")
  await feedback.execute(
    { line: USEFUL_LINE, verdict: "useful", tag: "Heads up" },
    { sessionID: SESSION },
  )
  await feedback.execute(
    { line: DISMISSED_LINE, verdict: "not_useful", tag: "You should know" },
    { sessionID: SESSION },
  )
  await state.tools.you_should_know_mark_known.execute({ line: KNOWN_LINE }, { sessionID: SESSION })
  await until(() => {
    const feedback = storage.values.get("state")?.feedback ?? []
    return (
      feedback.filter((entry) => entry.verdict === "useful").length === 1 &&
      feedback.filter((entry) => entry.verdict === "not_useful").length === 1
    )
  }, "the stored feedback entries")

  await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
  await until(() => prompts.length === 1, "the observer prompt")
  const prompt = prompts[0]
  const usefulSection = section(prompt, "Notes this person found useful (prefer similar):")
  const dismissedSection = section(prompt, "Notes this person dismissed (avoid similar):")
  const knownSection = section(prompt, "Topics the person said they already know (do not offer):")
  assert.match(usefulSection, /Heads up: The release script writes the artifact/)
  assert.match(dismissedSection, /You should know: The folder layout/)
  assert.match(knownSection, new RegExp(KNOWN_LINE.replace(".", "\\.")))

  const memory = await command("memory")
  assert.match(memory.text, /^useful: 1$/m)
  assert.match(memory.text, /^dismissed: 1$/m)
  assert.match(memory.text, /^known: 1$/m)
  assert.match(memory.text, /^stale dropped: 0$/m)
  assert.equal(memory.text.includes(USEFUL_LINE), false, "memory shows counts only for feedback")

  const reset = await command("reset memory")
  assert.equal(
    reset.text,
    "Memory cleared: useful and dismissed are empty and stale dropped notes are cleared; known and seen are unchanged.",
  )
  const after = await command("memory")
  assert.match(after.text, /^useful: 0$/m)
  assert.match(after.text, /^dismissed: 0$/m)
  assert.match(after.text, /^known: 1$/m)

  await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
  await until(() => prompts.length === 2, "the prompt after reset")
  const afterPrompt = prompts[1]
  assert.equal(
    section(afterPrompt, "Notes this person found useful (prefer similar):"),
    "(none)",
  )
  assert.equal(
    section(afterPrompt, "Notes this person dismissed (avoid similar):"),
    "(none)",
  )
  assert.match(
    section(afterPrompt, "Topics the person said they already know (do not offer):"),
    new RegExp(KNOWN_LINE.replace(".", "\\.")),
  )

  console.log(`feedback: useful -> ${usefulSection}`)
  console.log(`feedback: not_useful -> ${dismissedSection}`)
  console.log(`prompt: known -> ${knownSection}`)
  console.log(`memory: /ysk memory -> ${line(memory, "useful:")}, ${line(memory, "dismissed:")}, ${line(memory, "known:")}, ${line(memory, "seen:")}`)
  console.log(`reset: /ysk reset memory -> ${reset.text}`)
  console.log(
    `after reset: /ysk memory -> ${line(after, "useful:")}, ${line(after, "dismissed:")}, ${line(after, "known:")}`,
  )
  console.log(`after reset prompt: useful=(none), dismissed=(none), known kept`)
  console.log("RESULT memory ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
