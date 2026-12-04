// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"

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
const messages = Array.from({ length: 8 }, (_, index) => ({
  type: "assistant",
  content: [{ type: "text", text: `finished step ${index + 1}` }],
}))
const storage = memoryStorage()
const state = { hook: undefined, rpc: undefined }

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
      cards.push(clone(input))
      return { id: `item_${cards.length}` }
    },
  },
  model: {
    async default() {
      return { providerID: "demo", id: "model" }
    },
  },
  experimental: {
    generate: {
      text: async () => "learn: none",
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

  assert.equal(commands.size, 1)
  assert.equal([...commands.keys()][0], "ysk")

  const before = await command("")
  assert.match(before.text, /checks: 0 \/ 20/)
  assert.match(before.text, /overrides: none/)

  const change = await command("maxChecks 7")
  assert.equal(change.text, "maxChecks set to 7 (override).")

  await state.hook({ sessionID: SESSION })
  await until(
    async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
    "the demo check",
  )

  const after = await command("")
  assert.match(after.text, /checks: 1 \/ 7/)
  assert.match(after.text, /overrides: maxChecks/)
  assert.equal(cards.at(-1).metadata.source, "you-should-know")
  assert.equal(cards.at(-1).metadata.kind, "settings")
  assert.equal(cards.at(-1).resume, false)

  console.log(`command: /ysk -> ${line(before, "checks:")}`)
  console.log(`change: /ysk maxChecks 7 -> ${change.text}`)
  console.log(`status: /ysk -> ${line(after, "checks:")}, ${line(after, "overrides:")}`)
  console.log("RESULT settings ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
