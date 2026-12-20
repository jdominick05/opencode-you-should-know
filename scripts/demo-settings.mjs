// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"
import { YSK_COMMANDS } from "../settings.js"

const SESSION = "ses_settings_demo"
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-settings-demo-"))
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
const generateInputs = []
const messages = Array.from({ length: 8 }, (_, index) => ({
  type: "assistant",
  content: [{ type: "text", text: `finished step ${index + 1}` }],
}))
const storage = memoryStorage()
const state = { hook: undefined, rpc: undefined, modelDefaultCalls: 0, syntheticCalls: 0 }

const ctx = {
  app: { name: "OpenCode", version: "demo", channel: "demo" },
  options: { mobileForms: false, every: 2, minMessages: 2 },
  location: { directory: "/work/app" },
  storage,
  session: {
    async hook(_name, handler) {
      state.hook = handler
      return { async dispose() {} }
    },
    async get({ sessionID }) {
      return { data: { id: sessionID, location: { directory: "/work/app" } } }
    },
    async context() {
      return { data: messages }
    },
    async synthetic(input) {
      state.syntheticCalls += 1
      cards.push(clone(input))
      return { id: `item_${cards.length}` }
    },
  },
  model: {
    async default() {
      state.modelDefaultCalls += 1
      return { providerID: "demo", id: "model" }
    },
  },
  experimental: {
    generate: {
      text: async (input) => {
        generateInputs.push(clone(input.model))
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
      callback({ add() {} })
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

let teardown
try {
  process.env.XDG_STATE_HOME = STATE_HOME
  teardown = await plugin.setup(ctx)

  assert.equal(commands.size, YSK_COMMANDS.length)
  assert.deepEqual(
    [...commands.keys()],
    YSK_COMMANDS.map((item) => item.name),
  )

  // Namespaced `/ysk:*` command routes through the same parser and lease.
  await commands.get("ysk:afk").execute({ sessionID: SESSION, prompt: { text: "on" }, delivery: "queue" })
  assert.equal(cards.at(-1).text, "afk on (override).")
  await commands.get("ysk:reset").execute({ sessionID: SESSION, prompt: { text: "afk" }, delivery: "queue" })
  assert.equal(cards.at(-1).text, "afk reset to config: off.")

  const before = await command("")
  assert.match(before.text, /^checks: 0$/m)
  assert.match(before.text, /overrides: none/)
  assert.match(before.text, /observer model: same as session/)

  const unlimited = await command("maxChecks 0")
  assert.equal(unlimited.text, "maxChecks set to unlimited (override).")
  assert.equal(unlimited.description, "You should know: maxChecks set to unlimited (override).")

  const afkOn = await command("afk on")
  assert.equal(afkOn.text, "afk on (override).")
  assert.equal(afkOn.description, "You should know: afk on (override).")
  const afkStatus = await state.rpc.status({ sessionID: SESSION })
  assert.equal(afkStatus.afk, true)
  assert.equal(afkStatus.lastCommand?.summary, "afk on (override).")
  assert.equal(afkStatus.lastCommand?.kind, "ok")

  const afkOff = await command("afk off")
  assert.equal(afkOff.text, "afk off (override).")
  assert.equal(afkOff.description, "You should know: afk off (override).")
  assert.equal((await state.rpc.status({ sessionID: SESSION })).afk, false)
  await command("reset afk")

  const change = await command("maxChecks 7")
  assert.equal(change.text, "maxChecks set to 7 (override).")

  const observer = await command("observerModel demo/observer")
  assert.equal(observer.text, "observer model set to demo/observer (override).")

  await state.hook({ sessionID: SESSION })
  await until(
    async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
    "the demo check",
  )

  const after = await command("")
  assert.match(after.text, /checks: 1 \/ 7/)
  assert.match(after.text, /observer model: demo\/observer \(override\)/)
  assert.match(after.text, /overrides: observer model, maxChecks/)
  assert.equal(cards.at(-1).metadata.source, "you-should-know")
  assert.equal(cards.at(-1).metadata.kind, "settings")
  assert.equal(cards.at(-1).resume, false)
  assert.deepEqual(generateInputs[0], { providerID: "demo", id: "observer" })
  assert.equal(state.modelDefaultCalls, 0, "the configured model must skip the session model")

  const reset = await command("reset observerModel")
  assert.equal(reset.text, "observer model reset to config: same as session.")

  messages.push(...messages.slice(0, 2))
  await state.hook({ sessionID: SESSION })
  await until(
    async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
    "the demo check after reset",
  )
  assert.deepEqual(generateInputs[1], { providerID: "demo", id: "model" })
  assert.equal(state.modelDefaultCalls, 1, "reset must use the session model again")

  const final = await command("")
  assert.match(final.text, /checks: 2 \/ 7/)
  assert.match(final.text, /observer model: same as session/)
  assert.match(final.text, /overrides: maxChecks/)

  const uncapped = await command("reset maxChecks")
  assert.equal(uncapped.text, "maxChecks reset to config: unlimited.")
  const unlimitedStatus = await command("")
  assert.match(unlimitedStatus.text, /^checks: 2$/m)
  assert.match(unlimitedStatus.text, /overrides: none/)

  // With Desktop/TUI presence, `/ysk` delivers through RPC status (toast +
  // popover/panel) without queuing a synthetic message into the session inbox.
  await state.rpc.presence({ sessionID: SESSION })
  const syntheticBeforePresence = state.syntheticCalls
  await commands.get("ysk").execute({ sessionID: SESSION, prompt: { text: "afk on" }, delivery: "queue" })
  assert.equal(state.syntheticCalls, syntheticBeforePresence)
  const presentStatus = await state.rpc.status({ sessionID: SESSION })
  assert.equal(presentStatus.afk, true)
  assert.equal(presentStatus.lastCommand?.summary, "afk on (override).")
  await commands.get("ysk").execute({ sessionID: SESSION, prompt: { text: "reset afk" }, delivery: "queue" })
  assert.equal(state.syntheticCalls, syntheticBeforePresence)
  assert.equal((await state.rpc.status({ sessionID: SESSION })).afk, false)

  console.log(`command: /ysk -> ${line(before, "checks:")}, ${line(before, "observer model:")}`)
  console.log(`presence /ysk afk on -> status.afk=true, summary=${presentStatus.lastCommand?.summary}, synthetic=0`)
  console.log(`unlimited: /ysk maxChecks 0 -> ${unlimited.text}`)
  console.log(`change: /ysk maxChecks 7 -> ${change.text}`)
  console.log(`observer: /ysk observerModel demo/observer -> ${observer.text}`)
  console.log(
    `side call: ${generateInputs[0].providerID}/${generateInputs[0].id} (default model lookups: 0)`,
  )
  console.log(`capped status: /ysk -> ${line(after, "checks:")}, ${line(after, "overrides:")}`)
  console.log(`reset: /ysk reset observerModel -> ${reset.text}`)
  console.log(
    `side call after reset: ${generateInputs[1].providerID}/${generateInputs[1].id} (default model lookups: 1)`,
  )
  console.log(`final capped: /ysk -> ${line(final, "checks:")}, ${line(final, "observer model:")}`)
  console.log(`unlimited reset: /ysk reset maxChecks -> ${uncapped.text}`)
  console.log(`unlimited status: /ysk -> ${line(unlimitedStatus, "checks:")}, ${line(unlimitedStatus, "overrides:")}`)
  console.log("RESULT settings ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
