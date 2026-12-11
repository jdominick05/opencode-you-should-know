// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end Known, good catch demo: the feedback tool records a useful
// example first (replacing an older opposite verdict for the same line),
// then marks the topic known preserving it, so both records coexist. Plain
// Knew this on another topic removes its useful example instead. The
// observer prompt then shows
// the good-catch line in both the useful and known sections, and
// `/ysk memory` counts it as useful and known. The mobile form mapping and
// the TUI action effect for the sixth action are checked directly.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"
import { ACTION_OPTIONS, answerAction, formPayload } from "../mobile.js"
import { TUI_ACTIONS, actionEffect } from "../tui-model.js"

const SESSION = "ses_good_catch_demo"
const GOOD_LINE = "The release gate was already planned, and the catch still mattered."
const KNOWN_LINE = "Deployments need the maintenance window."
const OTHER_LINE = "The artifact name carries the version."
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-good-catch-demo-"))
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
  app: { name: "OpenCode", version: "demo", channel: "good-catch-demo" },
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

function feedbackEntries(verdict) {
  return (storage.values.get("state")?.feedback ?? []).filter((entry) => entry.verdict === verdict)
}

let teardown
try {
  // Client mappings for the sixth action, without a server.
  const options = formPayload({ line: GOOD_LINE, tag: "Heads up" }).fields[0].options
  assert.deepEqual(
    options.map((option) => option.value),
    ACTION_OPTIONS.map((option) => option.value),
  )
  assert.ok(options.some((option) => option.value === "known_useful" && option.label === "Known, good catch"))
  assert.equal(answerAction({ action: "known_useful" }), "known_useful")
  const goodCatch = TUI_ACTIONS.find((action) => action.id === "known_useful")
  assert.equal(goodCatch.key, "g")
  assert.equal(goodCatch.label, "Known, good catch")
  assert.deepEqual(actionEffect("known_useful"), {
    action: "known_useful",
    deliver: false,
    ask: false,
    known: true,
    verdict: "known_useful",
  })
  console.log("mobile: known_useful is the sixth form choice and maps to known_useful")
  console.log("tui: g Known, good catch -> known + useful, no delivery")

  process.env.XDG_STATE_HOME = STATE_HOME
  teardown = await plugin.setup(ctx)

  const feedback = state.tools.you_should_know_feedback
  assert.ok(feedback, "the feedback tool is registered")
  assert.deepEqual(feedback.input.properties.verdict.enum, ["useful", "not_useful", "known_useful"])

  // An older opposite verdict for the good-catch line: the useful-first write
  // inside known_useful replaces it, and mark-known then preserves the new
  // useful entry while removing older feedback for the line.
  await feedback.execute({ line: GOOD_LINE, verdict: "not_useful", tag: "Heads up" }, { sessionID: SESSION })
  await until(() => feedbackEntries("not_useful").length === 1, "the older dismissed example")

  const caught = await feedback.execute(
    { line: GOOD_LINE, verdict: "known_useful", tag: "Heads up" },
    { sessionID: SESSION },
  )
  assert.match(caught.content, /Recorded known_useful/)
  await until(
    () =>
      (storage.values.get("state")?.known ?? []).includes(GOOD_LINE) &&
      feedbackEntries("useful").some((entry) => entry.text === `Heads up: ${GOOD_LINE}`),
    "known plus useful for the good-catch line",
  )
  assert.equal(feedbackEntries("not_useful").length, 0, "the older verdict was replaced and removed")

  // Plain Knew this differs: a useful verdict recorded earlier for the plain
  // known line is removed when the topic is marked known.
  await feedback.execute({ line: KNOWN_LINE, verdict: "useful", tag: "You should know" }, { sessionID: SESSION })
  await state.tools.you_should_know_mark_known.execute({ line: KNOWN_LINE }, { sessionID: SESSION })
  await until(
    () =>
      (storage.values.get("state")?.known ?? []).includes(KNOWN_LINE) &&
      !feedbackEntries("useful").some((entry) => entry.text.includes(KNOWN_LINE)),
    "plain known removes its useful example",
  )

  // A later ordinary feedback write merges again and must not erase the
  // good-catch coexistence.
  await feedback.execute({ line: OTHER_LINE, verdict: "useful", tag: "You should know" }, { sessionID: SESSION })
  await until(() => feedbackEntries("useful").length === 2, "both useful examples")
  assert.ok(
    feedbackEntries("useful").some((entry) => entry.text === `Heads up: ${GOOD_LINE}`),
    "the good-catch useful entry survives later writes",
  )

  await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
  await until(() => prompts.length === 1, "the observer prompt")
  const prompt = prompts[0]
  const usefulSection = section(prompt, "Notes this person found useful (prefer similar):")
  const knownSection = section(prompt, "Topics the person said they already know (do not offer):")
  assert.match(usefulSection, new RegExp(GOOD_LINE.replace(".", "\\.")))
  assert.match(usefulSection, new RegExp(OTHER_LINE.replace(".", "\\.")))
  assert.match(knownSection, new RegExp(GOOD_LINE.replace(".", "\\.")))
  assert.match(knownSection, new RegExp(KNOWN_LINE.replace(".", "\\.")))

  const memory = await command("memory")
  assert.match(memory.text, /^useful: 2$/m)
  assert.match(memory.text, /^dismissed: 0$/m)
  assert.match(memory.text, /^known: 2$/m)

  console.log(`known_useful: known -> ${GOOD_LINE}`)
  console.log(`known_useful: useful -> Heads up: ${GOOD_LINE}`)
  console.log(`prompt: useful -> ${usefulSection.replace(/\n/g, " / ")}`)
  console.log(`prompt: known -> ${knownSection.replace(/\n/g, " / ")}`)
  console.log(`memory: /ysk memory -> ${line(memory, "useful:")}, ${line(memory, "dismissed:")}, ${line(memory, "known:")}, ${line(memory, "seen:")}`)
  console.log("RESULT good-catch ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
