// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../index.ts"
import {
  ACTION_OPTIONS,
  afkPrompt,
  answerAction,
  askPrompt,
  basicAuth,
  createMobileClient,
  discoverService,
  formPayload,
  loadServiceRegistration,
  normalizeServiceUrl,
  parseRegistration,
  safeError,
  serviceDirectory,
  serviceFileCandidates,
} from "../mobile.js"

const SESSION = "ses_phone"
const OTHER = "ses_phone_other"
const PASSWORD = ["local", "bridge", "pass"].join("-")
const NOTE = {
  line: "The build writes to the release directory before tests pass.",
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
const NOTE_2 = {
  line: "The mobile bridge reads the inbox before it blocks a check.",
  tag: "You should know",
  explanation: "**Inbox before blocking**\n- The check reconciles the pending note.",
}
const NOTE_RAW_2 = [
  `learn: ${NOTE_2.line}`,
  "tag: You should know",
  "explain:",
  "**Inbox before blocking**",
  "- The check reconciles the pending note.",
].join("\n")

const CLOSED = Symbol("closed")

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
      while (waiters.length) waiters.shift()(CLOSED)
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (values.length) {
          yield values.shift()
          continue
        }
        if (closed) return
        const next = await new Promise((resolve) => waiters.push(resolve))
        if (next === CLOSED) return
        yield next
      }
    },
  }
}

async function until(predicate, label, attempts = 300) {
  for (let index = 0; index < attempts; index++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function untilIdle(state, sessionID = SESSION) {
  await until(
    async () => (await state.rpc.status({ sessionID })).checking === false,
    "the check to finish",
  )
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function memoryStorage(initial = {}) {
  const values = new Map()
  for (const [key, value] of Object.entries(initial)) values.set(key, clone(value))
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

function storedForms(storage) {
  return [...storage.values.entries()]
    .filter(([key]) => key.startsWith("form:"))
    .map(([, value]) => value)
}

function presenceCancelMarker(storage, formID) {
  return storage.values.get(`presence-cancel:${encodeURIComponent(formID)}`)
}

function sessionRecord(storage, sessionID) {
  return storage.values.get(`session:${encodeURIComponent(sessionID)}`)
}

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}

function sendJSON(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
  response.end(body)
}

function sendEmpty(response) {
  response.writeHead(204)
  response.end()
}

async function startFakeApi(options = {}) {
  const state = {
    devices: options.devices ?? [{ id: "device-1" }],
    inbox: options.inbox ?? [{ id: "item_1" }],
    formState: options.formState ?? { status: "pending" },
    formGate: null,
    formRequests: [],
    forms: [],
    formCancels: [],
    formCancelFailures: 0,
    formCancelStatus: 0,
    inboxCancels: [],
    requests: [],
  }

  const server = http.createServer(async (request, response) => {
    state.requests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
    })

    if (request.headers.authorization !== basicAuth(PASSWORD)) {
      sendJSON(response, 401, { error: "unauthorized" })
      return
    }

    const pathname = new URL(request.url, "http://127.0.0.1").pathname
    if (request.method === "GET" && pathname === "/api/experimental/push") {
      sendJSON(response, 200, { data: { settings: { paused: false }, devices: state.devices } })
      return
    }

    const create = pathname.match(/^\/api\/session\/([^/]+)\/form$/)
    if (request.method === "POST" && create) {
      const body = JSON.parse(await readBody(request))
      state.formRequests.push(body)
      if (state.formGate) await state.formGate
      const id = `form_${state.forms.length + 1}`
      const record = { sessionID: decodeURIComponent(create[1]), body, response: { id, ...body } }
      state.forms.push(record)
      sendJSON(response, 200, record.response)
      return
    }

    const form = pathname.match(/^\/api\/session\/([^/]+)\/form\/([^/]+)$/)
    if (request.method === "GET" && form) {
      const sessionID = decodeURIComponent(form[1])
      const formID = decodeURIComponent(form[2])
      sendJSON(response, 200, {
        data: {
          id: formID,
          sessionID,
          title: "You should know",
          fields: [],
          state: state.formState,
        },
      })
      return
    }
    if (request.method === "DELETE" && form) {
      const sessionID = decodeURIComponent(form[1])
      const formID = decodeURIComponent(form[2])
      if (state.formCancelFailures > 0) {
        state.formCancelFailures -= 1
        sendJSON(response, 503, { error: "form cancel unavailable" })
        return
      }
      if (state.formCancelStatus) {
        const status = state.formCancelStatus
        state.formCancelStatus = 0
        sendJSON(response, status, { error: "form cancel status" })
        return
      }
      state.formCancels.push({ sessionID, formID })
      sendEmpty(response)
      return
    }

    const inboxList = pathname.match(/^\/api\/session\/([^/]+)\/inbox$/)
    if (request.method === "GET" && inboxList) {
      sendJSON(response, 200, { data: state.inbox })
      return
    }

    const inbox = pathname.match(/^\/api\/session\/([^/]+)\/inbox\/([^/]+)$/)
    if (request.method === "DELETE" && inbox) {
      state.inboxCancels.push({ sessionID: decodeURIComponent(inbox[1]), inboxID: decodeURIComponent(inbox[2]) })
      sendEmpty(response)
      return
    }

    sendJSON(response, 404, { error: "not found" })
  })

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()

  return {
    url: `http://127.0.0.1:${address.port}`,
    state,
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

async function writeServiceRegistration(root, channelName, url) {
  const directory = path.join(root, "opencode")
  await fs.promises.mkdir(directory, { recursive: true })
  const file = path.join(directory, `service-${channelName}.json`)
  await fs.promises.writeFile(file, JSON.stringify({ url, password: PASSWORD }), "utf8")
  return file
}

function assistantMessages(count) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant",
    content: [{ type: "text", text: `finished step ${index + 1}` }],
  }))
}

function makePluginState() {
  return {
    hook: undefined,
    rpc: undefined,
    events: undefined,
    eventChannels: [],
    messages: [],
    notes: [NOTE_RAW],
    generateCount: 0,
    inboxSeq: 1,
    prompts: [],
    saved: undefined,
    tools: {},
    commands: new Map(),
  }
}

function makePluginContext(state, channelName, options = {}) {
  state.messages = assistantMessages(options.messages ?? 8)
  state.notes = options.notes ?? [NOTE_RAW]
  const storage = options.storage ?? memoryStorage()

  return {
    app: { name: "OpenCode", version: "test", channel: channelName },
    options: { mobileForms: true, ...(options.options ?? {}) },
    location: { directory: "/work/app" },
    storage: {
      async get(key) {
        return storage.get(key)
      },
      async set(key, value) {
        await storage.set(key, value)
        if (key === "state") state.saved = clone(value)
      },
      async remove(key) {
        await storage.remove(key)
      },
      async scan(options) {
        return storage.scan(options)
      },
    },
    session: {
      async hook(_name, handler) {
        state.hook = handler
        return { async dispose() {} }
      },
      async get({ sessionID }) {
        return { data: { id: sessionID, location: { directory: "/work/app" } } }
      },
      async context() {
        return { data: state.messages }
      },
      async synthetic(input) {
        if (typeof options.synthetic === "function") return options.synthetic(input)
        return { id: `item_${state.inboxSeq++}` }
      },
      async prompt(input) {
        state.prompts.push(input)
        return { id: "message_1" }
      },
    },
    model: {
      async default() {
        return { providerID: "test", id: "model" }
      },
    },
    experimental: {
      generate: {
        text: async (...args) => {
          if (typeof options.generate === "function") return options.generate(...args)
          const note = state.notes[Math.min(state.generateCount, state.notes.length - 1)]
          state.generateCount += 1
          return note
        },
      },
    },
    event: {
      subscribe({ types = [], signal }) {
        const events = channel()
        state.eventChannels.push(events)
        if (types.includes("form.replied")) state.events = events
        if (signal) {
          if (signal.aborted) events.close()
          else signal.addEventListener("abort", () => events.close(), { once: true })
        }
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
            state.commands.set(definition.name, definition)
          },
        })
        return { async dispose() {} }
      },
      async list() {
        return {
          location: { directory: "/work/app" },
          data: [...state.commands.values()].map(({ name, description }) => ({ name, description })),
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
}

async function withMobilePlugin(run, options = {}) {
  const fake = await startFakeApi({ devices: options.devices, inbox: options.inbox })
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ysk-mobile-"))
  const channelName = "testch"
  await writeServiceRegistration(root, channelName, fake.url)
  const previous = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = root
  const pluginState = makePluginState()
  const storage = memoryStorage(options.initialStorage)
  const context = makePluginContext(pluginState, channelName, { ...options, storage })
  const teardown = await plugin.setup(context)
  try {
    await run({ fake, state: pluginState, storage })
  } finally {
    await teardown()
    if (previous === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previous
    await fs.promises.rm(root, { recursive: true, force: true })
    await fake.close()
  }
}

async function withRestartableMobilePlugin(run, options = {}) {
  const fake = await startFakeApi({ devices: options.devices, inbox: options.inbox })
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ysk-mobile-"))
  const channelName = "testch"
  const serviceFile = await writeServiceRegistration(root, channelName, fake.url)
  const previous = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = root
  const storage = memoryStorage(options.initialStorage)
  const instances = []

  const start = async () => {
    const pluginState = makePluginState()
    const context = makePluginContext(pluginState, channelName, { ...options, storage })
    const teardown = await plugin.setup(context)
    let closed = false
    const instance = {
      state: pluginState,
      async teardown() {
        if (closed) return
        closed = true
        await teardown()
      },
    }
    instances.push(instance)
    return instance
  }

  try {
    await run({ fake, start, storage, serviceFile })
  } finally {
    for (const instance of instances.reverse()) await instance.teardown()
    if (previous === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previous
    await fs.promises.rm(root, { recursive: true, force: true })
    await fake.close()
  }
}

test("service paths prefer XDG and the channel registration file", () => {
  const home = path.join("fixtures", "home")
  const xdg = path.join("fixtures", "state")

  assert.equal(
    serviceDirectory({ env: { XDG_STATE_HOME: xdg }, home }),
    path.join(xdg, "opencode"),
  )
  assert.equal(
    serviceDirectory({ env: {}, home }),
    path.join(home, ".local", "state", "opencode"),
  )

  const channelFiles = serviceFileCandidates({ env: { XDG_STATE_HOME: xdg }, channel: "stable" })
  assert.deepEqual(channelFiles, [
    path.join(xdg, "opencode", "service-stable.json"),
    path.join(xdg, "opencode", "service.json"),
  ])
  assert.deepEqual(serviceFileCandidates({ env: { XDG_STATE_HOME: xdg } }), [
    path.join(xdg, "opencode", "service.json"),
  ])

  const seen = []
  return loadServiceRegistration({
    candidates: channelFiles,
    readFile: async (file) => {
      seen.push(path.basename(file))
      if (path.basename(file) === "service-stable.json") {
        const error = new Error("missing")
        error.code = "ENOENT"
        throw error
      }
      return JSON.stringify({ url: "http://0.0.0.0:4096", password: PASSWORD })
    },
  }).then((registration) => {
    assert.deepEqual(seen, ["service-stable.json", "service.json"])
    assert.equal(registration.url, "http://127.0.0.1:4096")
  })
})

test("registration parsing normalizes loopback URLs and hides credentials", () => {
  assert.equal(normalizeServiceUrl("http://0.0.0.0:4096/"), "http://127.0.0.1:4096")
  assert.equal(normalizeServiceUrl("http://[::]:4096"), "http://127.0.0.1:4096")
  assert.equal(normalizeServiceUrl("http://user:secret@127.0.0.1:4096/base/"), "http://127.0.0.1:4096/base")

  const registration = parseRegistration(JSON.stringify({ url: "http://0.0.0.0:4096", password: PASSWORD }))
  assert.equal(registration.url, "http://127.0.0.1:4096")
  assert.equal(registration.password, PASSWORD)

  assert.throws(() => parseRegistration("not json"), /not valid JSON/)
  assert.throws(() => parseRegistration(JSON.stringify({ url: "http://127.0.0.1" })), /no password/)
  assert.throws(() => parseRegistration(JSON.stringify({ password: PASSWORD })), /no url/)
})

test("basic auth uses the opencode service user", () => {
  assert.equal(basicAuth(PASSWORD), `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`)
  const decoded = Buffer.from(basicAuth(PASSWORD).slice("Basic ".length), "base64").toString("utf8")
  assert.equal(decoded, `opencode:${PASSWORD}`)
})

test("the form payload uses the field title and description the phone shows", () => {
  const payload = formPayload(NOTE)
  assert.equal(payload.title, "You should know")
  assert.deepEqual(payload.metadata, { kind: "question", plugin: "you-should-know" })
  assert.equal(payload.fields.length, 1)

  const field = payload.fields[0]
  assert.equal(field.key, "action")
  assert.equal(field.type, "string")
  assert.equal(field.title, "Heads up")
  assert.equal(field.description, NOTE.line)
  assert.equal(field.custom, false)
  assert.deepEqual(field.options, ACTION_OPTIONS)
  assert.deepEqual(
    field.options.map((option) => option.label),
    ["Ask agent", "Knew this", "Dismiss"],
  )

  assert.equal(formPayload({ line: "A plain line.", tag: "You should know" }).fields[0].title, "You should know")
})

test("answers map exact options and forward custom text as ask", () => {
  assert.equal(answerAction({ action: "ask" }), "ask")
  assert.equal(answerAction({ action: "know" }), "know")
  assert.equal(answerAction({ action: "dismiss" }), "dismiss")
  assert.equal(answerAction({ action: ["know"] }), "know")
  assert.deepEqual(answerAction({ action: "Ask about the release order" }), {
    action: "ask",
    text: "Ask about the release order",
  })
  assert.deepEqual(answerAction("Tell it what to do instead"), {
    action: "ask",
    text: "Tell it what to do instead",
  })
  assert.equal(answerAction({ action: "" }), "dismiss")
  assert.equal(answerAction({ action: "   " }), "dismiss")
  assert.equal(answerAction({}), "dismiss")
  assert.equal(answerAction(null), "dismiss")
  assert.equal(answerAction(undefined), "dismiss")
  assert.equal(answerAction(42), "dismiss")
})

test("the ask prompt carries the note line and the explanation", () => {
  const prompt = askPrompt(NOTE)
  assert.match(prompt, /The build writes to the release directory/)
  assert.match(prompt, /artifact is written before the test gate/)
  assert.match(prompt, /Please explain/)
})

test("the ask prompt appends a custom answer as the person's instruction", () => {
  const prompt = askPrompt(NOTE, "Check the release script before rerunning the gate.")
  assert.match(prompt, /The build writes to the release directory/)
  assert.match(prompt, /artifact is written before the test gate/)
  assert.match(prompt, /The person added this instruction:/)
  assert.match(prompt, /Check the release script before rerunning the gate\./)
  assert.match(prompt, /Address the note with that instruction in mind\./)
})

test("the AFK prompt carries the note and the three triage instructions", () => {
  const prompt = afkPrompt(NOTE)
  assert.match(prompt, /Heads up/)
  assert.match(prompt, /The build writes to the release directory/)
  assert.match(prompt, /artifact is written before the test gate/)
  assert.match(prompt, /you_should_know_mark_known/)
  assert.match(prompt, /already knew this/)
  assert.match(prompt, /act on it now\. Do not ask the user; they are away\./)
  assert.match(prompt, /noise or not actionable/)

  const plain = afkPrompt({ line: "A plain line.", tag: "You should know" })
  assert.match(plain, /\*\*You should know\*\* \u00b7 A plain line\./)
  assert.equal(plain.includes("undefined"), false)
})

test("HTTP calls create, read, cancel and check push devices", async () => {
  const fake = await startFakeApi({ formState: { status: "answered", answer: { action: "know" } } })
  try {
    const client = createMobileClient({ url: fake.url, password: PASSWORD })
    const push = await client.pushInfo()
    assert.equal(push.devices.length, 1)

    const created = await client.createForm(SESSION, formPayload(NOTE))
    assert.equal(created.id, "form_1")
    assert.equal(fake.state.forms.length, 1)
    assert.equal(fake.state.forms[0].sessionID, SESSION)
    assert.equal(fake.state.forms[0].body.fields[0].title, "Heads up")
    assert.equal(fake.state.forms[0].body.fields[0].description, NOTE.line)

    const formState = await client.getForm(SESSION, created.id)
    assert.equal(formState.status, "answered")
    assert.deepEqual(formState.answer, { action: "know" })

    const inbox = await client.listInbox(SESSION)
    assert.deepEqual(inbox, [{ id: "item_1" }])

    await client.cancelForm(SESSION, created.id)
    assert.deepEqual(fake.state.formCancels, [{ sessionID: SESSION, formID: created.id }])

    await client.cancelInbox(SESSION, "item_1")
    assert.deepEqual(fake.state.inboxCancels, [{ sessionID: SESSION, inboxID: "item_1" }])

    assert.equal(fake.state.requests.every((entry) => entry.authorization === basicAuth(PASSWORD)), true)
  } finally {
    await fake.close()
  }
})

test("a 401 and a transport failure never expose the password", async () => {
  const fake = await startFakeApi()
  try {
    const wrong = createMobileClient({ url: fake.url, password: `${PASSWORD}-wrong` })
    let message = ""
    try {
      await wrong.pushInfo()
      assert.fail("the unauthorized call should fail")
    } catch (error) {
      message = error.message
    }
    assert.match(message, /returned 401/)
    assert.equal(message.includes(PASSWORD), false)

    const broken = createMobileClient({
      url: "http://127.0.0.1:1",
      password: PASSWORD,
      fetchImpl: async () => {
        throw new Error(`transport failed with ${PASSWORD}`)
      },
    })
    let transportMessage = ""
    try {
      await broken.pushInfo()
      assert.fail("the transport call should fail")
    } catch (error) {
      transportMessage = error.message
    }
    assert.match(transportMessage, /failed/)
    assert.equal(transportMessage.includes(PASSWORD), false)
    assert.equal(safeError(new Error(`Basic ${PASSWORD}`)).includes(PASSWORD), false)
  } finally {
    await fake.close()
  }
})

test("discoverService reads the registration and returns a working client", async () => {
  const fake = await startFakeApi()
  try {
    const client = await discoverService({
      candidates: [path.join("fixtures", "service.json")],
      readFile: async () => JSON.stringify({ url: fake.url, password: PASSWORD }),
    })
    const push = await client.pushInfo()
    assert.equal(push.devices.length, 1)
  } finally {
    await fake.close()
  }
})

test("a form reply of ask cancels the inbox note and prompts the agent", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")
    assert.equal(fake.state.forms[0].body.title, "You should know")
    assert.equal(fake.state.forms[0].body.fields[0].title, "Heads up")
    assert.equal(fake.state.forms[0].body.fields[0].description, NOTE.line)

    state.events.push({
      type: "form.replied",
      data: { id: fake.state.forms[0].response.id, sessionID: SESSION, answer: { action: "ask" } },
    })

    await until(() => state.prompts.length === 1, "the ask prompt")
    assert.match(state.prompts[0].text, /The build writes to the release directory/)
    assert.match(state.prompts[0].text, /artifact is written before the test gate/)
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
  })
})

test("a form reply of know records the line and cancels the inbox note", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.replied",
      data: { id: fake.state.forms[0].response.id, sessionID: SESSION, answer: { action: "know" } },
    })

    await until(() => state.saved?.known?.includes(NOTE.line) === true, "the known state")
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(state.prompts.length, 0)
  })
})

test("an empty form answer still dismisses the note", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.replied",
      data: {
        id: fake.state.forms[0].response.id,
        sessionID: SESSION,
        answer: { action: "   " },
      },
    })

    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(state.prompts.length, 0)
    assert.equal(state.saved?.known?.length ?? 0, 0)
  })
})

test("a custom form answer carries the note and the person's text to the agent", async () => {
  const instruction = "Check the release script before rerunning the gate."
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.replied",
      data: {
        id: fake.state.forms[0].response.id,
        sessionID: SESSION,
        answer: { action: instruction },
      },
    })

    await until(() => state.prompts.length === 1, "the ask prompt")
    assert.match(state.prompts[0].text, /The build writes to the release directory/)
    assert.match(state.prompts[0].text, /artifact is written before the test gate/)
    assert.match(state.prompts[0].text, /The person added this instruction:/)
    assert.match(state.prompts[0].text, /Check the release script before rerunning the gate\./)
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
    assert.equal(state.saved?.known?.length ?? 0, 0)
  })
})

test("a desktop presence suppresses the form; a mobile-only session still gets one", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.rpc.presence({ sessionID: SESSION })
    await state.hook({ sessionID: SESSION })
    await until(() => state.saved?.seen?.length === 1, "the desktop check")
    assert.equal(fake.state.forms.length, 0, "the desktop must not get a duplicate form")
  })

  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile-only form")
    assert.equal(fake.state.forms[0].sessionID, SESSION)
  })
})

test("desktop presence cancels an existing form but keeps the inbox note", async () => {
  await withMobilePlugin(async ({ fake, state, storage }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")
    const formID = fake.state.forms[0].response.id

    await state.rpc.presence({ sessionID: SESSION })

    await until(() => fake.state.formCancels.length === 1, "the form cancel")
    assert.equal(fake.state.formCancels[0].formID, formID)
    assert.deepEqual(fake.state.inbox, [{ id: "item_1" }])
    assert.equal(fake.state.inboxCancels.length, 0, "the desktop card's inbox note must stay")
    await until(() => storedForms(storage).length === 0, "the forgotten form")
  })
})

test("desktop presence from one instance suppresses a form created by another", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    const second = await start()

    await first.state.rpc.presence({ sessionID: SESSION })
    await second.state.hook({ sessionID: SESSION })

    await until(() => storage.values.get("state")?.seen?.length === 1, "the second instance's check")
    assert.equal(fake.state.forms.length, 0, "the shared presence must suppress the form")
    assert.equal(storedForms(storage).length, 0)
  })
})

test("desktop presence from one instance cancels another instance's form and keeps the inbox note", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    const second = await start()

    await second.state.hook({ sessionID: SESSION })
    await until(() => storedForms(storage).length === 1, "the second instance's stored form")
    const formID = storedForms(storage)[0].formID

    await first.state.rpc.presence({ sessionID: SESSION })

    await until(() => fake.state.formCancels.length === 1, "the cross-instance form cancel")
    assert.equal(fake.state.formCancels[0].formID, formID)

    // The creating instance receives the host's form.cancelled event. The
    // shared marker tells it this was the desktop, so the inbox note stays and
    // a late reply to the forgotten form cannot prompt.
    second.state.events.push({
      type: "form.cancelled",
      data: { id: formID, sessionID: SESSION },
    })
    second.state.events.push({
      type: "form.replied",
      data: { id: formID, sessionID: SESSION, answer: { action: "ask" } },
    })
    await new Promise((resolve) => setTimeout(resolve, 100))

    assert.equal(storedForms(storage).length, 0, "the shared form record is removed")
    assert.equal(fake.state.inboxCancels.length, 0, "the inbox note must survive")
    assert.deepEqual(fake.state.inbox, [{ id: "item_1" }])
    assert.equal(second.state.prompts.length, 0, "the second instance forgot the form")
  })
})

test("a failed desktop form cancel keeps the stored form and retries", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    const second = await start()

    await second.state.hook({ sessionID: SESSION })
    await until(() => storedForms(storage).length === 1, "the second instance's stored form")
    const formID = storedForms(storage)[0].formID

    fake.state.formCancelFailures = 1
    await first.state.rpc.presence({ sessionID: SESSION })

    assert.equal(fake.state.formCancels.length, 0, "the first DELETE failed")
    assert.equal(storedForms(storage).length, 1, "the stored form survives for retry")
    assert.equal(storedForms(storage)[0].formID, formID)
    assert.equal(
      presenceCancelMarker(storage, formID),
      undefined,
      "a rejected DELETE clears the stale marker",
    )

    // The next heartbeat writes a fresh marker, retries the DELETE and only
    // then forgets the form.
    await first.state.rpc.presence({ sessionID: SESSION })
    await until(() => fake.state.formCancels.length === 1, "the retried form cancel")
    await until(() => storedForms(storage).length === 0, "the retried form removal")
    assert.equal(fake.state.formCancels[0].formID, formID)
    assert.equal(typeof presenceCancelMarker(storage, formID)?.at, "number", "the retry keeps a fresh marker")
    assert.equal(fake.state.inboxCancels.length, 0, "the inbox note must survive")
  })
})

test("a phone cancel after a rejected desktop cancel still removes the inbox note", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    const second = await start()

    await second.state.hook({ sessionID: SESSION })
    await until(() => storedForms(storage).length === 1, "the second instance's stored form")
    const formID = storedForms(storage)[0].formID

    fake.state.formCancelFailures = 1
    await first.state.rpc.presence({ sessionID: SESSION })
    assert.equal(storedForms(storage).length, 1, "the rejected form stays for retry")
    assert.equal(
      presenceCancelMarker(storage, formID),
      undefined,
      "the failed DELETE must not leave a desktop marker",
    )

    // The person closes the duplicate form on the phone before a retry. With
    // the marker gone this is a normal phone cancel and settles the inbox.
    second.state.events.push({
      type: "form.cancelled",
      data: { id: formID, sessionID: SESSION },
    })

    await until(() => fake.state.inboxCancels.length === 1, "the phone inbox cancel")
    await until(() => storedForms(storage).length === 0, "the phone form removal")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
    assert.equal(presenceCancelMarker(storage, formID), undefined)
  })
})

test("a heartbeat with no mobile client keeps the form for a later retry", async () => {
  const stored = {
    formID: "form_saved",
    sessionID: SESSION,
    inboxID: "item_1",
    note: NOTE,
    at: Date.now(),
  }
  await withRestartableMobilePlugin(
    async ({ fake, start, storage, serviceFile }) => {
      await fs.promises.rm(serviceFile)
      const first = await start()
      await first.state.rpc.presence({ sessionID: SESSION })

      assert.equal(fake.state.formCancels.length, 0)
      assert.equal(storedForms(storage).length, 1, "no client must not drop the form")
      assert.equal(storedForms(storage)[0].formID, stored.formID)

      await fs.promises.writeFile(
        serviceFile,
        JSON.stringify({ url: fake.url, password: PASSWORD }),
        "utf8",
      )
      const second = await start()
      await second.state.rpc.presence({ sessionID: SESSION })

      await until(() => fake.state.formCancels.length === 1, "the later heartbeat cancel")
      await until(() => storedForms(storage).length === 0, "the later form removal")
      assert.equal(fake.state.formCancels[0].formID, stored.formID)
      assert.equal(fake.state.inboxCancels.length, 0, "the inbox note must survive")
    },
    { initialStorage: { "form:form_saved": stored } },
  )
})

test("a 404 or 410 from the host still clears the stored form", async () => {
  for (const status of [404, 410]) {
    await withMobilePlugin(async ({ fake, state, storage }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => storedForms(storage).length === 1, "the mobile form")
      const formID = storedForms(storage)[0].formID
      fake.state.formCancelStatus = status

      await state.rpc.presence({ sessionID: SESSION })

      await until(() => storedForms(storage).length === 0, `the ${status} form removal`)
      assert.equal(typeof presenceCancelMarker(storage, formID)?.at, "number", "the marker stays for a late event")
      assert.equal(fake.state.inboxCancels.length, 0, "the inbox note must survive")
    })
  }
})

test("form.cancelled cancels the queued inbox note", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.cancelled",
      data: { id: fake.state.forms[0].response.id, sessionID: SESSION },
    })

    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(state.saved?.known?.length ?? 0, 0)
  })
})

test("delivering the inbox note cancels the mobile form", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "session.inbox.delivered",
      data: { sessionID: SESSION, inboxID: "item_1" },
    })

    await until(() => fake.state.formCancels.length === 1, "the form cancel")
    assert.equal(fake.state.formCancels[0].formID, fake.state.forms[0].response.id)
    assert.equal(state.prompts.length, 0)
  })
})

test("a form that arrives after the inbox note settled is cancelled", async () => {
  let releaseForm
  const gate = new Promise((resolve) => {
    releaseForm = resolve
  })

  await withMobilePlugin(async ({ fake, state }) => {
    fake.state.formGate = gate
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.formRequests.length === 1, "the in-flight form request")

    state.events.push({
      type: "session.inbox.delivered",
      data: { sessionID: SESSION, inboxID: "item_1" },
    })
    fake.state.inbox = []
    await new Promise((resolve) => setTimeout(resolve, 20))

    releaseForm()
    await until(() => fake.state.formCancels.length === 1, "the late form cancel")
    assert.equal(fake.state.formCancels[0].formID, "form_1")
    assert.equal(state.prompts.length, 0)
  })
})

test("a late form is tracked and retried when the desktop cancel is rejected", async () => {
  let releaseForm
  const gate = new Promise((resolve) => {
    releaseForm = resolve
  })

  await withMobilePlugin(async ({ fake, state, storage }) => {
    fake.state.formGate = gate
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.formRequests.length === 1, "the in-flight form request")

    await state.rpc.presence({ sessionID: SESSION })
    fake.state.formCancelFailures = 1
    releaseForm()

    await until(() => storedForms(storage).length === 1, "the late form record")
    await until(() => fake.state.formCancelFailures === 0, "the rejected late DELETE")
    const formID = storedForms(storage)[0].formID
    assert.equal(formID, "form_1")
    assert.equal(fake.state.formCancels.length, 0, "the late DELETE was rejected")
    assert.equal(
      presenceCancelMarker(storage, formID),
      undefined,
      "the rejected late DELETE clears the marker",
    )
    assert.equal(fake.state.inboxCancels.length, 0, "the inbox note must survive")

    // The next heartbeat finds the tracked record, writes a fresh marker and
    // finishes the cancellation.
    await state.rpc.presence({ sessionID: SESSION })
    await until(() => fake.state.formCancels.length === 1, "the retried late form cancel")
    await until(() => storedForms(storage).length === 0, "the retried late form removal")
    assert.equal(fake.state.formCancels[0].formID, formID)
    assert.equal(typeof presenceCancelMarker(storage, formID)?.at, "number")
    assert.equal(fake.state.inboxCancels.length, 0, "the inbox note must survive the retry")
  })
})

test("a buffered phone answer wins over late desktop presence", async () => {
  let releaseForm
  const gate = new Promise((resolve) => {
    releaseForm = resolve
  })

  await withMobilePlugin(async ({ fake, state, storage }) => {
    fake.state.formGate = gate
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.formRequests.length === 1, "the in-flight form request")

    state.events.push({
      type: "form.replied",
      data: {
        id: "form_1",
        sessionID: SESSION,
        answer: { action: "Check the release order before rerunning the gate." },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await state.rpc.presence({ sessionID: SESSION })
    releaseForm()

    await until(() => state.prompts.length === 1, "the buffered ask prompt")
    assert.match(state.prompts[0].text, /The build writes to the release directory/)
    assert.match(state.prompts[0].text, /Check the release order before rerunning the gate\./)
    await until(() => fake.state.inboxCancels.length === 1, "the buffered reply inbox cancel")
    assert.equal(storedForms(storage).length, 0)
    assert.equal(fake.state.formCancels.length, 0, "the answer must not be replaced by a desktop cancel")
  })
})

test("a buffered phone cancel wins over late desktop presence", async () => {
  let releaseForm
  const gate = new Promise((resolve) => {
    releaseForm = resolve
  })

  await withMobilePlugin(async ({ fake, state, storage }) => {
    fake.state.formGate = gate
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.formRequests.length === 1, "the in-flight form request")

    state.events.push({
      type: "form.cancelled",
      data: { id: "form_1", sessionID: SESSION },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await state.rpc.presence({ sessionID: SESSION })
    releaseForm()

    await until(() => fake.state.inboxCancels.length === 1, "the buffered cancel inbox cancel")
    assert.equal(storedForms(storage).length, 0)
    assert.equal(fake.state.formCancels.length, 0)
    assert.equal(state.prompts.length, 0)
  })
})

test("an already-answered late form is settled before desktop cancellation", async () => {
  let releaseForm
  const gate = new Promise((resolve) => {
    releaseForm = resolve
  })

  await withMobilePlugin(async ({ fake, state, storage }) => {
    fake.state.formGate = gate
    fake.state.formState = { status: "answered", answer: { action: "know" } }
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.formRequests.length === 1, "the in-flight form request")

    await state.rpc.presence({ sessionID: SESSION })
    releaseForm()

    await until(() => state.saved?.known?.includes(NOTE.line) === true, "the answered form")
    await until(() => fake.state.inboxCancels.length === 1, "the answered form inbox cancel")
    assert.equal(storedForms(storage).length, 0)
    assert.equal(fake.state.formCancels.length, 0)
  })
})

test("a form answer received before creation returns is replayed", async () => {
  let releaseForm
  const gate = new Promise((resolve) => {
    releaseForm = resolve
  })

  await withMobilePlugin(async ({ fake, state }) => {
    fake.state.formGate = gate
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.formRequests.length === 1, "the in-flight form request")

    state.events.push({
      type: "form.replied",
      data: { id: "form_1", sessionID: SESSION, answer: { action: "ask" } },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    releaseForm()
    await until(() => state.prompts.length === 1, "the replayed ask prompt")
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.match(state.prompts[0].text, /The build writes to the release directory/)
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
  })
})

test("a pending form survives a plugin reload and still answers", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    await first.state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the first mobile form")
    const formID = fake.state.forms[0].response.id
    await until(() => storedForms(storage).length === 1, "the stored mobile form")
    await untilIdle(first.state)
    await first.teardown()

    const second = await start()
    second.state.events.push({
      type: "form.replied",
      data: { id: formID, sessionID: SESSION, answer: { action: "ask" } },
    })

    await until(() => second.state.prompts.length === 1, "the restored ask prompt")
    await until(() => fake.state.inboxCancels.length === 1, "the restored inbox cancel")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
    await until(() => storedForms(storage).length === 0, "the stored form removal")
  })
})

test("a 0.1.3 form in the whole-state key is migrated to its own key", async () => {
  const legacyForm = {
    formID: "form_legacy",
    sessionID: SESSION,
    inboxID: "item_1",
    note: NOTE,
  }
  await withRestartableMobilePlugin(
    async ({ start, storage }) => {
      const first = await start()
      await until(
        () => storedForms(storage).some((form) => form.formID === "form_legacy"),
        "the migrated form",
      )
      assert.equal(storage.values.get("state")?.forms, undefined, "the legacy forms field is removed")
      await first.teardown()

      const second = await start()
      await until(() => storedForms(storage).length === 1, "the form after reload")
      assert.equal(second.state.prompts.length, 0)
    },
    {
      initialStorage: {
        state: { enabled: true, known: [], seen: [], sessions: {}, forms: [legacyForm] },
      },
    },
  )
})

test("an answered form is settled when the plugin reloads", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    await first.state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the first mobile form")
    const formID = fake.state.forms[0].response.id
    await untilIdle(first.state)
    await first.teardown()

    fake.state.formState = { status: "answered", answer: { action: "know" } }
    const second = await start()
    await until(() => second.state.saved?.known?.includes(NOTE.line) === true, "the restored known save")
    await until(() => fake.state.inboxCancels.length === 1, "the restored inbox cancel")
    await until(() => storedForms(storage).length === 0, "the settled form removal")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
    assert.equal(second.state.prompts.length, 0)
    assert.equal(fake.state.formCancels.some((entry) => entry.formID === formID), false)
  })
})

test("a cancelled form is settled when the plugin reloads", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    await first.state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the first mobile form")
    await untilIdle(first.state)
    await first.teardown()

    fake.state.formState = { status: "cancelled" }
    const second = await start()
    await until(() => fake.state.inboxCancels.length === 1, "the restored inbox cancel")
    await until(() => storedForms(storage).length === 0, "the cancelled form removal")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
    assert.equal(second.state.prompts.length, 0)
  })
})

test("a restored form whose inbox item is gone is cancelled", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    await first.state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the first mobile form")
    const formID = fake.state.forms[0].response.id
    await untilIdle(first.state)
    await first.teardown()

    fake.state.inbox = []
    const second = await start()
    await until(() => fake.state.formCancels.length === 1, "the restored form cancel")
    await until(() => storedForms(storage).length === 0, "the restored form removal")
    assert.equal(fake.state.formCancels[0].formID, formID)
    assert.equal(second.state.prompts.length, 0)
  })
})

test("a form removed by one instance is not resurrected by a stale instance", async () => {
  await withRestartableMobilePlugin(async ({ fake, start, storage }) => {
    const first = await start()
    await first.state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the first mobile form")
    const formID = fake.state.forms[0].response.id
    await untilIdle(first.state)

    // Loaded after the form exists, so this instance keeps form 1 in memory.
    const second = await start()
    second.state.notes = [NOTE_RAW_2]

    // The first instance settles the form and removes only its own key.
    first.state.events.push({
      type: "form.replied",
      data: { id: formID, sessionID: SESSION, answer: { action: "dismiss" } },
    })
    await until(() => storedForms(storage).length === 0, "the first form removal")

    // The stale instance stores its own form. It must write only that form.
    await second.state.hook({ sessionID: OTHER })
    await until(() => fake.state.forms.length === 2, "the second mobile form")
    await until(() => storedForms(storage).length === 1, "the second form storage write")
    assert.equal(storedForms(storage).some((form) => form.formID === formID), false)
    assert.equal(storedForms(storage).length, 1)
    assert.equal(storedForms(storage)[0].sessionID, OTHER)

    // A global write from the first instance must not drop the live form.
    const knownLine = "Deployments need the maintenance window."
    await first.state.rpc.markKnown({ line: knownLine })
    await until(
      () => first.state.saved?.known?.includes(knownLine) === true,
      "the first instance's global save",
    )
    assert.equal(
      storedForms(storage).some((form) => form.sessionID === OTHER),
      true,
      "the live form must survive the stale global write",
    )
  })
})

test("no form is created when no push device is registered", async () => {
  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(
        async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
        "the check to finish",
      )
      assert.equal(fake.state.forms.length, 0)
      assert.equal(state.saved?.seen?.length, 1)
    },
    { devices: [] },
  )
})

test("an older form cancels its own inbox item, not the newest pending note", async () => {
  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 1, "the first mobile form")
      const firstFormID = fake.state.forms[0].response.id
      await untilIdle(state)

      // A forced check can create a second note/form while the first awaits an
      // answer. waiting now points at item_2, but form_1 still belongs to item_1.
      await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
      await until(() => fake.state.forms.length === 2, "the second mobile form")

      state.events.push({
        type: "form.replied",
        data: { id: firstFormID, sessionID: SESSION, answer: { action: "dismiss" } },
      })

      await until(() => fake.state.inboxCancels.length === 1, "the first inbox cancel")
      assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
      assert.equal(fake.state.inboxCancels.some((entry) => entry.inboxID === "item_2"), false)
    },
    { notes: [NOTE_RAW, NOTE_RAW_2] },
  )
})

test("reconciling a missing inbox note cancels only its paired form", async () => {
  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 1, "the first mobile form")
      const firstFormID = fake.state.forms[0].response.id
      await untilIdle(state)

      await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
      await until(() => fake.state.forms.length === 2, "the second mobile form")
      const secondFormID = fake.state.forms[1].response.id

      // The fake inbox still has item_1, so item_2 is the missing tracked item.
      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.formCancels.length === 1, "the paired form cancel")
      assert.equal(fake.state.formCancels[0].formID, secondFormID)
      assert.equal(
        fake.state.formCancels.some((entry) => entry.formID === firstFormID),
        false,
      )
    },
    { notes: [NOTE_RAW, NOTE_RAW_2] },
  )
})

test("a stale waiting note is reconciled against the real inbox", async () => {
  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 1, "the first mobile form")
      const firstFormID = fake.state.forms[0].response.id
      await untilIdle(state)

      // A delivery event was missed: the inbox is empty but `waiting` still
      // holds the old item. The next idle must reconcile and continue.
      fake.state.inbox = []
      state.messages.push(...assistantMessages(2))

      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 2, "the check after reconciliation")
      assert.equal(fake.state.forms[1].body.fields[0].description, NOTE_2.line)
      assert.equal(
        fake.state.formCancels.some((entry) => entry.formID === firstFormID),
        true,
      )
      assert.equal(fake.state.inboxCancels.length, 0)
    },
    {
      messages: 20,
      options: { every: 2, minMessages: 2 },
      notes: [NOTE_RAW, NOTE_RAW_2],
    },
  )
})

test("two instances starting together run one check, one note and one form", async () => {
  let generateCalls = 0
  let syntheticCalls = 0
  const side = deferred()

  await withRestartableMobilePlugin(
    async ({ fake, start, storage }) => {
      const first = await start()
      const second = await start()

      // Both idle hooks fire before either check can acquire the lease.
      await Promise.all([
        first.state.hook({ sessionID: SESSION }),
        second.state.hook({ sessionID: SESSION }),
      ])

      await until(() => generateCalls === 1, "the single side call")
      await until(async () => {
        const a = await first.state.rpc.status({ sessionID: SESSION })
        const b = await second.state.rpc.status({ sessionID: SESSION })
        return !a.checking || !b.checking
      }, "the losing instance to skip")

      assert.equal(generateCalls, 1, "only one instance may call the side model")
      assert.equal(syntheticCalls, 0)
      assert.equal(fake.state.forms.length, 0)

      side.resolve(NOTE_RAW)
      await until(() => fake.state.forms.length === 1, "the single mobile form")
      await until(async () => {
        const a = await first.state.rpc.status({ sessionID: SESSION })
        const b = await second.state.rpc.status({ sessionID: SESSION })
        return !a.checking && !b.checking
      }, "both checks to settle")

      assert.equal(generateCalls, 1)
      assert.equal(syntheticCalls, 1, "exactly one note may be queued")
      assert.equal(fake.state.forms.length, 1)
      assert.equal(storedForms(storage).length, 1)
      assert.equal(storedForms(storage)[0].inboxID, "item_1")
      assert.equal(sessionRecord(storage, SESSION)?.checks, 1)
    },
    {
      options: { every: 2, minMessages: 2, maxChecks: 20 },
      generate: () => {
        generateCalls += 1
        return side.promise
      },
      synthetic: async () => {
        syntheticCalls += 1
        return { id: "item_1" }
      },
    },
  )
})

test("the inbox pre-check blocks a check when another instance queued the note", async () => {
  await withRestartableMobilePlugin(
    async ({ fake, start, storage }) => {
      // This instance loads before the note exists, so its waiting map is empty.
      const second = await start()
      const first = await start()

      await first.state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 1, "the first mobile form")
      assert.equal(first.state.generateCount, 1)
      assert.equal(storedForms(storage)[0].inboxID, "item_1")
      await untilIdle(first.state)

      // The host has the synthetic note queued; this instance never saw it.
      fake.state.inbox = [
        {
          id: "item_1",
          type: "synthetic",
          payload: { metadata: { source: "you-should-know" } },
        },
      ]
      second.state.messages.push(...assistantMessages(2))
      await second.state.hook({ sessionID: SESSION })
      await until(
        async () => (await second.state.rpc.status({ sessionID: SESSION })).checking === false,
        "the inbox pre-check skip",
      )

      assert.equal(second.state.generateCount, 0, "the queued note must stop the side call")
      assert.equal(fake.state.forms.length, 1)

      // `waiting` now holds the foreign item, so a later idle still skips.
      second.state.messages.push(...assistantMessages(2))
      await second.state.hook({ sessionID: SESSION })
      await until(
        async () => (await second.state.rpc.status({ sessionID: SESSION })).checking === false,
        "the waiting skip",
      )
      assert.equal(second.state.generateCount, 0)
      assert.equal(fake.state.forms.length, 1)
    },
    {
      options: { every: 2, minMessages: 2, maxChecks: 20 },
    },
  )
})

test("a side call past the timeout posts nothing and releases the lease", async () => {
  let calls = 0
  let notes = 0
  let releaseFirst
  const first = new Promise((resolve) => {
    releaseFirst = resolve
  })

  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => calls === 1, "the timed-out side call")
      await until(
        async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
        "the side-call timeout",
      )
      assert.equal(notes, 0)
      assert.equal(fake.state.forms.length, 0)

      // Resolve after the timeout. The race has already settled, so this late
      // result must not queue a note or create a form.
      releaseFirst(NOTE_RAW)
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(notes, 0, "a late side result must not post a note")
      assert.equal(fake.state.forms.length, 0)

      state.messages.push(...assistantMessages(2))
      await state.hook({ sessionID: SESSION })
      await until(() => calls === 2 && fake.state.forms.length === 1, "the later check")
      assert.equal(notes, 1, "the next check must be able to take the lease")
    },
    {
      options: { every: 2, minMessages: 2, sideCallTimeoutMs: 50 },
      generate: () => {
        calls += 1
        return calls === 1 ? first : NOTE_RAW
      },
      synthetic: async () => {
        notes += 1
        return { id: "item_1" }
      },
    },
  )
})
