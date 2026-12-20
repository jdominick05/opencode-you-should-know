// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end AFK demo: enable AFK through `/ysk`, run one check, and prove the
// note reaches the main agent as a prompt with no synthetic note and no mobile
// form. Also simulates the main agent's mark-known tool and a reset.

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"

const SESSION = "ses_afk_demo"
const PASSWORD = ["demo", "afk", "pass"].join("-")
const NOTE_LINE = "Rotate the signing key before the release."
const NOTE_RAW = [
  `learn: ${NOTE_LINE}`,
  "tag: Heads up",
  "explain:",
  "**Rotate before release**",
  "- The old key stops working at the cutover.",
].join("\n")

const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-afk-demo-"))
const previousStateHome = process.env.XDG_STATE_HOME

const state = {
  forms: [],
  prompts: [],
  cards: [],
  noteCards: [],
  tools: {},
  hook: undefined,
  rpc: undefined,
}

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
  for (let index = 0; index < 300; index++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname
  if (request.method === "GET" && pathname === "/api/experimental/push") {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: { settings: { paused: false }, devices: [{ id: "demo-device" }] } }))
    return
  }
  if (request.method === "POST" && /^\/api\/session\/[^/]+\/form$/.test(pathname)) {
    request.resume()
    const form = { id: `form_${state.forms.length + 1}`, sessionID: SESSION }
    state.forms.push(form)
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify(form))
    return
  }
  if (request.method === "GET" && /^\/api\/session\/[^/]+\/inbox$/.test(pathname)) {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: [] }))
    return
  }
  if (request.method === "DELETE") {
    response.writeHead(204)
    response.end()
    return
  }
  response.writeHead(404, { "content-type": "application/json" })
  response.end(JSON.stringify({ error: "not found" }))
})

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
const storage = memoryStorage()
const messages = Array.from({ length: 8 }, (_, index) => ({
  type: "assistant",
  content: [{ type: "text", text: `finished step ${index + 1}` }],
}))

const ctx = {
  app: { name: "OpenCode", version: "demo", channel: "afk-demo" },
  options: { mobileForms: true, every: 2, minMessages: 2 },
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
      state.cards.push(clone(input))
      if (input?.metadata?.kind !== "settings") state.noteCards.push(clone(input))
      return { id: `item_${state.cards.length}` }
    },
    async prompt(input) {
      state.prompts.push(clone(input))
      return { id: `message_${state.prompts.length}` }
    },
  },
  model: {
    async default() {
      return { providerID: "demo", id: "model" }
    },
  },
  experimental: {
    generate: {
      text: async () => NOTE_RAW,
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
          if (definition.name === "ysk") state.command = definition
        },
      })
      return { async dispose() {} }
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
  await state.command.execute({ sessionID: SESSION, prompt: { text }, delivery: "queue" })
  const card = state.cards.at(-1)
  assert.ok(card, "the command must post one card")
  return card
}

function field(card, prefix) {
  return card.text.split("\n").find((item) => item.startsWith(prefix)) ?? ""
}

let teardown
try {
  const serviceFile = path.join(STATE_HOME, "opencode", "service-afk-demo.json")
  await fs.promises.mkdir(path.dirname(serviceFile), { recursive: true })
  await fs.promises.writeFile(
    serviceFile,
    JSON.stringify({ url: `http://127.0.0.1:${address.port}`, password: PASSWORD }),
    "utf8",
  )
  process.env.XDG_STATE_HOME = STATE_HOME

  teardown = await plugin.setup(ctx)

  const before = await command("")
  assert.match(before.text, /afk: off/)

  const change = await command("afk on")
  assert.equal(change.text, "afk on (override).")
  const enabled = await command("")
  assert.match(enabled.text, /afk: on \(override\)/)

  await state.hook({ sessionID: SESSION })
  await until(() => state.prompts.length === 1, "the AFK prompt")
  await until(
    async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
    "the AFK check to finish",
  )

  const prompt = state.prompts[0]
  assert.equal(prompt.sessionID, SESSION)
  assert.ok(prompt.text.includes(NOTE_LINE), "the prompt carries the note line")
  assert.match(prompt.text, /Heads up/)
  assert.match(prompt.text, /old key stops working/)
  assert.match(prompt.text, /you_should_know_mark_known/)
  assert.equal(state.noteCards.length, 0, "AFK must not create a synthetic note")
  assert.equal(state.forms.length, 0, "AFK must not create a mobile form")

  await until(() => (storage.values.get("state")?.seen ?? []).includes(NOTE_LINE), "the seen line")
  const tool = state.tools.you_should_know_mark_known
  assert.ok(tool, "the mark-known tool is registered")
  await tool.execute({ line: NOTE_LINE }, { sessionID: SESSION })
  await until(() => (storage.values.get("state")?.known ?? []).includes(NOTE_LINE), "the known line")
  assert.equal(
    (storage.values.get("state")?.seen ?? []).includes(NOTE_LINE),
    false,
    "mark-known removes the line from seen",
  )

  const reset = await command("reset afk")
  assert.equal(reset.text, "afk reset to config: off.")
  const after = await command("")
  assert.match(after.text, /afk: off/)

  console.log(`command: /ysk afk on -> ${change.text}`)
  console.log(`status: ${field(enabled, "afk:")}`)
  console.log(`delivery: prompt to ${prompt.sessionID}, synthetic notes=0, forms=0`)
  console.log(`prompt: ${prompt.text.split("\n")[2]}`)
  console.log(`known: seen=0, known=1 after you_should_know_mark_known`)
  console.log(`reset: /ysk reset afk -> ${reset.text}`)
  console.log(`final: ${field(after, "afk:")}`)
  console.log("RESULT afk ok")
} finally {
  if (teardown) await teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}
