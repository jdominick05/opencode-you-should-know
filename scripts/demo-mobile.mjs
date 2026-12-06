// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"
import {
  answerAction,
  askPrompt,
  basicAuth,
  discoverService,
  formPayload,
} from "../mobile.js"

const SESSION = "ses_demo"
const PASSWORD = ["demo", "bridge", "pass"].join("-")
const NOTE = {
  line: "The release artifact is written before the test gate passes.",
  tag: "Heads up",
  explanation: "**Release order**\n- The artifact is written before the test gate.",
}
const NOTE_RAW = [
  `learn: ${NOTE.line}`,
  "tag: Heads up",
  "explain:",
  "**Release order**",
  "- The artifact is written before the test gate.",
].join("\n")

const state = {
  devices: [{ id: "demo-device" }],
  forms: [],
  formState: { status: "pending" },
  formCancels: [],
  inboxCancels: [],
}

async function body(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}

const server = http.createServer(async (request, response) => {
  if (request.headers.authorization !== basicAuth(PASSWORD)) {
    response.writeHead(401, { "content-type": "application/json" })
    response.end(JSON.stringify({ error: "unauthorized" }))
    return
  }

  const pathname = new URL(request.url, "http://127.0.0.1").pathname
  if (request.method === "GET" && pathname === "/api/experimental/push") {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: { settings: { paused: false }, devices: state.devices } }))
    return
  }

  if (request.method === "POST" && pathname === `/api/session/${SESSION}/form`) {
    const payload = JSON.parse(await body(request))
    const id = `form_${state.forms.length + 1}`
    const form = { id, ...payload }
    state.forms.push({ sessionID: SESSION, body: payload, response: form })
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify(form))
    return
  }

  const form = pathname.match(/^\/api\/session\/([^/]+)\/form\/([^/]+)$/)
  if (request.method === "GET" && form) {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(
      JSON.stringify({
        data: {
          id: decodeURIComponent(form[2]),
          sessionID: decodeURIComponent(form[1]),
          title: "You should know",
          fields: [],
          state: state.formState,
        },
      }),
    )
    return
  }

  if (request.method === "DELETE" && form) {
    state.formCancels.push(decodeURIComponent(form[2]))
    response.writeHead(204)
    response.end()
    return
  }

  if (request.method === "GET" && pathname === `/api/session/${SESSION}/inbox`) {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: [{ id: "item_demo" }] }))
    return
  }

  if (request.method === "DELETE" && pathname === `/api/session/${SESSION}/inbox/item_demo`) {
    state.inboxCancels.push("item_demo")
    response.writeHead(204)
    response.end()
    return
  }

  response.writeHead(404, { "content-type": "application/json" })
  response.end(JSON.stringify({ error: "not found" }))
})

function channel() {
  const values = []
  const waiters = []
  let closed = false

  return {
    push(value) {
      if (closed) return
      const waiter = waiters.shift()
      if (waiter) waiter(value)
      else values.push(value)
    },
    close() {
      if (closed) return
      closed = true
      while (waiters.length) waiters.shift()(null)
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (values.length) {
          yield values.shift()
          continue
        }
        if (closed) return
        const next = await new Promise((resolve) => waiters.push(resolve))
        if (next === null) return
        yield next
      }
    },
  }
}

function memoryStorage() {
  const values = new Map()
  return {
    values,
    async get(key) {
      return values.get(key)
    },
    async set(key, value) {
      values.set(key, value)
    },
    async remove(key) {
      values.delete(key)
    },
    async scan({ prefix = "" } = {}) {
      const entries = [...values.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({ key, value }))
      return { entries, ...(entries.length ? { next: entries[entries.length - 1].key } : {}) }
    },
  }
}

async function until(predicate, label) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function startPlugin() {
  const storage = memoryStorage()
  const subscribers = []
  const events = {
    push(value) {
      for (const subscriber of subscribers) subscriber.push(value)
    },
  }
  const prompts = []
  const pluginState = { hook: undefined, rpc: undefined, events, prompts }
  let generateCount = 0
  const context = {
    app: { name: "OpenCode", version: "demo", channel: "demo" },
    options: { mobileForms: true, every: 2, minMessages: 2 },
    location: { directory: "/work/app" },
    storage,
    session: {
      async hook(_name, handler) {
        pluginState.hook = handler
        return { async dispose() {} }
      },
      async get({ sessionID }) {
        return { data: { id: sessionID, location: { directory: "/work/app" } } }
      },
      async context() {
        return {
          data: Array.from({ length: 2 }, (_, index) => ({
            type: "assistant",
            content: [{ type: "text", text: `finished step ${index + 1}` }],
          })),
        }
      },
      async synthetic() {
        return { id: "item_demo" }
      },
      async prompt(input) {
        prompts.push(input)
        return { id: "message_demo" }
      },
    },
    model: {
      async default() {
        return { providerID: "test", id: "model" }
      },
    },
    experimental: {
      generate: {
        async text() {
          if (generateCount === 0) {
            generateCount += 1
            return NOTE_RAW
          }
          return "learn: none"
        },
      },
    },
    event: {
      subscribe({ signal }) {
        // Each subscription is its own stream, as on a real host; a pushed
        // event reaches every open subscriber.
        const events = channel()
        subscribers.push(events)
        if (signal) {
          if (signal.aborted) events.close()
          else signal.addEventListener("abort", () => events.close(), { once: true })
        }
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
        callback({ add() {} })
        return { async dispose() {} }
      },
      async list() {
        return { location: { directory: "/work/app" }, data: [] }
      },
    },
    rpc: {
      async register(_definition, implementation) {
        pluginState.rpc = implementation
        return {}
      },
    },
  }

  return plugin.setup(context).then((teardown) => ({ ...pluginState, storage, teardown }))
}

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
const url = `http://127.0.0.1:${address.port}`
const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ysk-mobile-demo-"))
const previous = process.env.XDG_STATE_HOME

try {
  const directory = path.join(root, "opencode")
  await fs.promises.mkdir(directory, { recursive: true })
  await fs.promises.writeFile(
    path.join(directory, "service-demo.json"),
    JSON.stringify({ url, password: PASSWORD }),
    "utf8",
  )
  process.env.XDG_STATE_HOME = root

  const client = await discoverService({ channel: "demo" })
  const push = await client.pushInfo()
  assert.equal(push.devices.length, 1, "a push device is registered")

  const created = await client.createForm(SESSION, formPayload(NOTE))
  assert.equal(created.id, "form_1")
  assert.equal(created.fields[0].title, NOTE.tag)
  assert.equal(created.fields[0].description, NOTE.line)

  state.formState = { status: "answered", answer: { action: "know" } }
  const formState = await client.getForm(SESSION, created.id)
  assert.equal(formState.status, "answered")
  assert.equal(answerAction(formState.answer), "know")
  assert.deepEqual(answerAction({ action: "Show me the failing test." }), {
    action: "ask",
    text: "Show me the failing test.",
  })
  assert.equal(answerAction({ action: "   " }), "dismiss")

  await client.cancelForm(SESSION, created.id)
  await client.cancelInbox(SESSION, "item_demo")
  assert.deepEqual(state.formCancels, ["form_1"])
  assert.deepEqual(state.inboxCancels, ["item_demo"])
  state.forms.length = 0
  state.formCancels.length = 0
  state.inboxCancels.length = 0
  state.formState = { status: "pending" }

  // Desktop mounted first: the session has presence, so no mobile form.
  const desktop = await startPlugin()
  try {
    await desktop.rpc.presence({ sessionID: SESSION })
    await desktop.hook({ sessionID: SESSION })
    await until(
      () => (desktop.storage.values.get("state")?.seen?.length ?? 0) === 1,
      "the desktop check",
    )
    assert.equal(state.forms.length, 0, "desktop presence must suppress the form")
  } finally {
    await desktop.teardown()
  }

  // Mobile-only: the form exists; a later desktop mount records presence but
  // leaves the existing form and the inbox note for the person to dismiss.
  const mobile = await startPlugin()
  try {
    await mobile.hook({ sessionID: SESSION })
    await until(() => state.forms.length === 1, "the mobile-only form")
    await mobile.rpc.presence({ sessionID: SESSION })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(state.formCancels, [], "presence must leave an existing form alone")
    assert.deepEqual(state.inboxCancels, [], "presence must not cancel the inbox note")
    assert.equal(state.forms.length, 1)
  } finally {
    await mobile.teardown()
  }

  // Useful: the same note reaches the agent, then a positive example is saved.
  const useful = await startPlugin()
  try {
    const before = state.forms.length
    await useful.hook({ sessionID: SESSION })
    await until(() => state.forms.length === before + 1, "the useful form")
    const formID = state.forms[before].response.id
    useful.events.push({
      type: "form.replied",
      data: { id: formID, sessionID: SESSION, answer: { action: "useful" } },
    })
    await until(() => useful.prompts.length === 1, "the useful prompt")
    assert.equal(useful.prompts[0].text, askPrompt(NOTE), "Useful delivers the same note as Ask")
    await until(
      () =>
        (useful.storage.values.get("state")?.feedback ?? []).some(
          (entry) => entry.verdict === "useful" && entry.text === `Heads up: ${NOTE.line}`,
        ),
      "the useful feedback entry",
    )
  } finally {
    await useful.teardown()
  }

  // Custom text: the main agent receives the note plus the person's words.
  const custom = await startPlugin()
  try {
    const before = state.forms.length
    await custom.hook({ sessionID: SESSION })
    await until(() => state.forms.length === before + 1, "the custom-answer form")
    const formID = state.forms[before].response.id
    custom.events.push({
      type: "form.replied",
      data: {
        id: formID,
        sessionID: SESSION,
        answer: { action: "Compare the release script with the test gate." },
      },
    })
    await until(() => custom.prompts.length === 1, "the custom-answer prompt")
    assert.match(custom.prompts[0].text, /The release artifact is written/)
    assert.match(custom.prompts[0].text, /Compare the release script with the test gate\./)
    assert.match(custom.prompts[0].text, /The person added this instruction:/)
  } finally {
    await custom.teardown()
  }

  console.log(`push devices: ${push.devices.length}`)
  console.log(`form: ${created.id}, header=${created.fields[0].title}, answer=${formState.status}`)
  console.log("desktop presence: suppressed a new form; an existing form and inbox were left alone")
  console.log("useful: note reached the agent prompt; positive example recorded")
  console.log("custom answer: note and instruction reached the agent prompt")
  console.log("RESULT mobile ok")
} finally {
  if (previous === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previous
  await fs.promises.rm(root, { recursive: true, force: true })
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}
