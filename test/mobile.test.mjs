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
      state.formCancels.push({ sessionID: decodeURIComponent(form[1]), formID: decodeURIComponent(form[2]) })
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
    syntheticCalls: 0,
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
        if (key === "state") {
          state.saved = clone(value)
          state.saved.useful = (value.feedback ?? [])
            .filter((entry) => entry.verdict === "useful")
            .sort((a, b) => a.at - b.at)
            .map((entry) => entry.text)
          state.saved.dismissed = (value.feedback ?? [])
            .filter((entry) => entry.verdict === "not_useful")
            .sort((a, b) => a.at - b.at)
            .map((entry) => entry.text)
        }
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
        state.syntheticCalls += 1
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
  const storage = options.storage ?? memoryStorage(options.initialStorage)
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
  await writeServiceRegistration(root, channelName, fake.url)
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
    await run({ fake, start, storage })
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
    ["Useful", "Ask agent", "Knew this", "Known, good catch", "Not useful", "Dismiss"],
  )
  assert.deepEqual(
    field.options.map((option) => option.value),
    ["useful", "ask", "know", "known_useful", "not_useful", "dismiss"],
  )

  assert.equal(formPayload({ line: "A plain line.", tag: "You should know" }).fields[0].title, "You should know")
})

test("the form payload appends the basis line to the description only when present", () => {
  const basedOnAt = Date.UTC(2026, 11, 11, 0, 30, 0)
  const withBasis = formPayload({ ...NOTE, basedOnAt })
  assert.equal(
    withBasis.fields[0].description,
    `${NOTE.line}\n\nBased on the session up to 2026-12-11T00:30:00.000Z`,
  )
  // The six actions and the rest of the schema are unchanged.
  assert.deepEqual(withBasis.fields[0].options, ACTION_OPTIONS)
  assert.equal(withBasis.fields.length, 1)
  assert.equal(withBasis.fields[0].key, "action")
  // Without a basis (or with an invalid one) the description is the line only.
  assert.equal(formPayload(NOTE).fields[0].description, NOTE.line)
  assert.equal(formPayload({ ...NOTE, basedOnAt: "soon" }).fields[0].description, NOTE.line)
})

test("the ask and AFK prompts carry the basis line when present", () => {
  const basedOnAt = Date.UTC(2026, 11, 11, 0, 30, 0)
  const basis = "Based on the session up to 2026-12-11T00:30:00.000Z"
  assert.match(askPrompt({ ...NOTE, basedOnAt }), new RegExp(basis.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(afkPrompt({ ...NOTE, basedOnAt }), new RegExp(basis.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.doesNotMatch(askPrompt(NOTE), /Based on the session/)
  assert.doesNotMatch(afkPrompt(NOTE), /Based on the session/)
})

test("answers map exact options and forward custom text as ask", () => {
  assert.equal(answerAction({ action: "useful" }), "useful")
  assert.equal(answerAction({ action: "ask" }), "ask")
  assert.equal(answerAction({ action: "know" }), "know")
  assert.equal(answerAction({ action: "known_useful" }), "known_useful")
  assert.equal(answerAction({ action: ["known_useful"] }), "known_useful")
  assert.equal(answerAction({ action: "not_useful" }), "not_useful")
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

test("the AFK prompt asks for mark-known or explicit useful/not-useful feedback", () => {
  const prompt = afkPrompt(NOTE)
  assert.match(prompt, /Heads up/)
  assert.match(prompt, /The build writes to the release directory/)
  assert.match(prompt, /artifact is written before the test gate/)
  assert.match(prompt, /you_should_know_mark_known/)
  assert.match(prompt, /already knew this/)
  assert.match(prompt, /you_should_know_feedback/)
  assert.match(prompt, /"verdict": "useful"/)
  assert.match(prompt, /"verdict": "not_useful"/)
  assert.match(prompt, /act on it now\. After acting/)
  assert.match(prompt, /Do not ask the user; they are away\./)
  assert.match(prompt, /noise or not actionable/)

  const plain = afkPrompt({ line: "A plain line.", tag: "You should know" })
  assert.match(plain, /\*\*You should know\*\* \u00b7 A plain line\./)
  assert.equal(plain.includes("undefined"), false)
})

test("the AFK prompt with an id offers the id or a distinctive part of the line", () => {
  const prompt = afkPrompt(NOTE, { id: "n17-g1" })
  assert.match(prompt, /^note id: n17-g1$/m)
  assert.match(prompt, /\{"id": "n17-g1"\}/)
  assert.match(prompt, /\{"id": "n17-g1", "verdict": "useful"\}/)
  assert.match(prompt, /\{"id": "n17-g1", "verdict": "not_useful"\}/)
  assert.match(prompt, /distinctive part of the line/)
  assert.match(prompt, /do not need to reproduce typographic punctuation exactly/)
  // No id means today's exact line/tag JSON is kept.
  const plain = afkPrompt(NOTE)
  assert.match(plain, /distinctive part of the line/)
  assert.match(plain, /"line": "The build writes to the release directory before tests pass\."/)
  assert.match(plain, /"tag": "Heads up"/)
  assert.doesNotMatch(plain, /^note id:/m)
})

test("the AFK prompt away wording keeps do-not-wait and they-are-away guidance", () => {
  for (const prompt of [afkPrompt(NOTE), afkPrompt(NOTE, { id: "n3-g1" }), afkPrompt(NOTE, { present: false })]) {
    assert.match(prompt, /while I am away/)
    assert.match(prompt, /do not wait for me/)
    assert.match(prompt, /Do not ask the user; they are away\./)
  }
})

test("the AFK prompt present wording drops the away guidance and asks to confirm", () => {
  for (const prompt of [
    afkPrompt(NOTE, { present: true }),
    afkPrompt(NOTE, { id: "n17-g1", present: true }),
  ]) {
    assert.doesNotMatch(prompt, /do not wait for me/i)
    assert.doesNotMatch(prompt, /they are away/i)
    assert.doesNotMatch(prompt, /while I am away/i)
    assert.match(prompt, /person (appears to be )?present/i)
    assert.match(prompt, /destructive or irreversible/)
    assert.match(prompt, /confirm/)
  }
  assert.match(afkPrompt(NOTE, { id: "n17-g1", present: true }), /^note id: n17-g1$/m)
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
    assert.equal(state.prompts[0].text, askPrompt(NOTE))
    assert.match(state.prompts[0].text, /The build writes to the release directory/)
    assert.match(state.prompts[0].text, /artifact is written before the test gate/)
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(fake.state.inboxCancels[0].inboxID, "item_1")
    assert.equal(state.saved?.useful?.length ?? 0, 0, "Ask is neutral")
    assert.equal(state.saved?.dismissed?.length ?? 0, 0)
  })
})

test("a form reply of useful prompts the note and records a useful example", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.replied",
      data: { id: fake.state.forms[0].response.id, sessionID: SESSION, answer: { action: "useful" } },
    })

    await until(() => state.prompts.length === 1, "the useful prompt")
    assert.equal(state.prompts[0].text, askPrompt(NOTE), "Useful delivers the same note as Ask")
    await until(
      () => state.saved?.useful?.includes(`Heads up: ${NOTE.line}`) === true,
      "the useful example",
    )
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(state.saved?.dismissed?.length ?? 0, 0)
  })
})

test("a failed useful feedback write does not block the note delivery", async () => {
  const storage = memoryStorage()
  let failed = false
  const failing = {
    ...storage,
    async set(key, value) {
      if (key === "state" && (value?.feedback ?? []).some((entry) => entry.verdict === "useful")) {
        failed = true
        throw new Error("simulated feedback write failure")
      }
      await storage.set(key, value)
    },
  }

  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 1, "the mobile form")

      state.events.push({
        type: "form.replied",
        data: { id: fake.state.forms[0].response.id, sessionID: SESSION, answer: { action: "useful" } },
      })

      await until(() => failed, "the failed useful save")
      assert.equal(state.prompts.length, 1, "the prompt is the delivery and must still happen")
      assert.equal(state.prompts[0].text, askPrompt(NOTE))
      assert.equal(state.saved?.useful?.length ?? 0, 0)
    },
    { storage: failing },
  )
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
    assert.equal(state.saved?.useful?.length ?? 0, 0)
    assert.equal(state.saved?.dismissed?.length ?? 0, 0)
  })
})

test("a form reply of known_useful records known plus a useful example and delivers nothing", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.replied",
      data: {
        id: fake.state.forms[0].response.id,
        sessionID: SESSION,
        answer: { action: "known_useful" },
      },
    })

    await until(() => state.saved?.known?.includes(NOTE.line) === true, "the known state")
    await until(
      () => state.saved?.useful?.includes(`Heads up: ${NOTE.line}`) === true,
      "the useful example",
    )
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(state.prompts.length, 0, "known_useful must not deliver the note like Useful")
    assert.equal(state.saved?.dismissed?.includes(`Heads up: ${NOTE.line}`) ?? false, false)
  })
})

test("a form reply of not_useful records a dismissed example", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")

    state.events.push({
      type: "form.replied",
      data: { id: fake.state.forms[0].response.id, sessionID: SESSION, answer: { action: "not_useful" } },
    })

    await until(
      () => state.saved?.dismissed?.includes(`Heads up: ${NOTE.line}`) === true,
      "the dismissed example",
    )
    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.equal(state.prompts.length, 0)
    assert.equal(state.saved?.useful?.length ?? 0, 0)
  })
})

test("a form reply of dismiss is a neutral clear and records no verdict", async () => {
  await withMobilePlugin(async ({ fake, state }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")
    await state.tools.you_should_know_feedback.execute(
      { line: "An earlier example.", verdict: "not_useful", tag: "You should know" },
      { sessionID: SESSION },
    )
    await until(() => state.saved?.dismissed?.length === 1, "the earlier example")

    state.events.push({
      type: "form.replied",
      data: { id: fake.state.forms[0].response.id, sessionID: SESSION, answer: { action: "dismiss" } },
    })

    await until(() => fake.state.inboxCancels.length === 1, "the inbox cancel")
    assert.deepEqual(state.saved?.dismissed, ["You should know: An earlier example."])
    assert.equal(state.saved?.useful?.length ?? 0, 0)
    assert.equal(state.saved?.dismissed?.includes(`Heads up: ${NOTE.line}`), false)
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
    assert.equal(state.saved?.useful?.length ?? 0, 0)
    assert.equal(state.saved?.dismissed?.length ?? 0, 0)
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
    assert.equal(state.saved?.useful?.length ?? 0, 0, "custom Ask text is neutral")
    assert.equal(state.saved?.dismissed?.length ?? 0, 0)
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

test("desktop presence leaves an existing form and the inbox note alone", async () => {
  await withMobilePlugin(async ({ fake, state, storage }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")
    const formID = fake.state.forms[0].response.id

    await state.rpc.presence({ sessionID: SESSION })
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(fake.state.formCancels.length, 0, "presence must not cancel an existing form")
    assert.equal(fake.state.inboxCancels.length, 0, "presence must not cancel the inbox note")
    assert.deepEqual(fake.state.inbox, [{ id: "item_1" }])
    assert.equal(storedForms(storage).length, 1)
    assert.equal(storedForms(storage)[0].formID, formID)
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

test("a desktop note skips the inbox and form, survives a prompt and clears on ask", async () => {
  await withMobilePlugin(
    async ({ fake, state, storage }) => {
      await state.rpc.presence({ sessionID: SESSION })
      await state.hook({ sessionID: SESSION })
      await until(() => state.saved?.seen?.includes(NOTE.line) === true, "the desktop note")
      await untilIdle(state)

      const status = await state.rpc.status({ sessionID: SESSION })
      assert.equal(status.note?.line, NOTE.line)
      assert.equal(state.syntheticCalls, 0, "no synthetic inbox item")
      assert.equal(storedForms(storage).length, 0)
      assert.equal(fake.state.forms.length, 0, "no mobile form")
      assert.deepEqual(fake.state.inbox, [{ id: "item_1" }], "the inbox was not touched")
      assert.equal(fake.state.inboxCancels.length, 0)
      assert.equal(
        fake.state.requests.some((entry) => String(entry.url).includes("/form")),
        false,
        "no mobile form request",
      )

      // Presence can expire while the note is pending. The note must stay
      // visible and must not turn into a mobile form.
      storage.values.set(`presence:${encodeURIComponent(SESSION)}`, { at: Date.now() - 120_000 })
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note?.line, NOTE.line)

      // A normal prompt adds assistant messages but does not deliver or clear
      // the plugin note; the next idle is blocked instead of stacking a note.
      state.messages.push({ type: "user", text: "Please continue." }, ...assistantMessages(2))
      await state.hook({ sessionID: SESSION })
      await untilIdle(state)
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(state.generateCount, 1, "the pending desktop note must block the check")
      assert.equal(state.syntheticCalls, 0)
      assert.equal(fake.state.forms.length, 0)
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note?.line, NOTE.line)

      // Ask keeps the note in the composer and dismisses the plugin copy with
      // no verdict: asking for an explanation is not positive feedback.
      const composer = status.note
      assert.deepEqual(await state.rpc.dismiss({ sessionID: SESSION, line: NOTE.line }), { ok: true })
      assert.equal(composer?.line, NOTE.line)
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note, undefined)
      assert.equal(state.saved?.seen?.includes(NOTE.line), true)
      assert.equal(state.saved?.useful?.length ?? 0, 0)
      assert.equal(state.saved?.dismissed?.length ?? 0, 0)

      // The next idle runs, proving the desktop note never set `waiting`.
      state.messages.push(...assistantMessages(2))
      await state.hook({ sessionID: SESSION })
      await until(() => state.generateCount === 2, "the check after dismiss")
      await untilIdle(state)
      assert.equal(fake.state.forms.length, 0)
    },
    { options: { every: 2, minMessages: 2 } },
  )
})

test("presence adopts a queued inbox note and the sticky note keeps its actions", async () => {
  await withMobilePlugin(
    async ({ fake, state, storage }) => {
      // Without desktop presence the note is the normal synthetic inbox item
      // and a mobile form is created for it.
      await state.hook({ sessionID: SESSION })
      await until(() => fake.state.forms.length === 1, "the queued mobile form")
      await untilIdle(state)
      assert.equal(state.syntheticCalls, 1)
      assert.equal(storedForms(storage).length, 1)

      // The host now holds the plugin's synthetic note in the inbox.
      fake.state.inbox = [
        {
          id: "item_1",
          type: "synthetic",
          payload: {
            metadata: {
              source: "you-should-know",
              tag: NOTE.tag,
              line: NOTE.line,
              explanation: NOTE.explanation,
            },
          },
        },
      ]

      await state.rpc.presence({ sessionID: SESSION })
      await until(() => fake.state.inboxCancels.length === 1, "the adopted inbox cancel")
      assert.deepEqual(fake.state.inboxCancels[0], { sessionID: SESSION, inboxID: "item_1" })
      await until(() => fake.state.formCancels.length === 1, "the paired form cancel")
      assert.equal(fake.state.formCancels[0].formID, "form_1")
      await until(
        async () => (await state.rpc.status({ sessionID: SESSION })).note?.line === NOTE.line,
        "the adopted sticky note",
      )
      assert.equal(storedForms(storage).length, 0)
      fake.state.inbox = []

      // A prompt does not deliver or clear the adopted note.
      state.messages.push({ type: "user", text: "Please continue." }, ...assistantMessages(2))
      await state.hook({ sessionID: SESSION })
      await untilIdle(state)
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(state.generateCount, 1, "the adopted note must block the next check")
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note?.line, NOTE.line)

      // Useful records a positive verdict, clears the note and leaves the line
      // in seen.
      assert.deepEqual(
        await state.rpc.dismiss({ sessionID: SESSION, line: NOTE.line, verdict: "useful" }),
        { ok: true },
      )
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note, undefined)
      assert.equal(state.saved?.seen?.includes(NOTE.line), true)
      assert.equal(state.saved?.useful?.includes(`Heads up: ${NOTE.line}`), true)

      // The adopted note's waiting marker is gone, so the cadence can run.
      state.messages.push(...assistantMessages(2))
      await state.hook({ sessionID: SESSION })
      await until(() => state.generateCount === 2, "the check after adoption dismiss")
      await untilIdle(state)

      const queue = async (id, line) => {
        fake.state.inbox = [
          {
            id,
            type: "synthetic",
            payload: {
              metadata: { source: "you-should-know", tag: "You should know", line, explanation: "" },
            },
          },
        ]
        await state.rpc.presence({ sessionID: SESSION })
        await until(
          async () => (await state.rpc.status({ sessionID: SESSION })).note?.line === line,
          `the adopted note ${id}`,
        )
      }

      // Knew this marks known, clears both feedback lists and clears the note.
      const knownLine = "A note known after desktop adoption."
      await queue("item_2", knownLine)
      await state.tools.you_should_know_feedback.execute(
        { line: knownLine, verdict: "useful", tag: "You should know" },
        { sessionID: SESSION },
      )
      await state.tools.you_should_know_feedback.execute(
        { line: knownLine, verdict: "not_useful", tag: "You should know" },
        { sessionID: SESSION },
      )
      await state.rpc.markKnown({ sessionID: SESSION, line: knownLine })
      await state.rpc.dismiss({ sessionID: SESSION, line: knownLine })
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note, undefined)
      assert.equal(state.saved?.known?.includes(knownLine), true)
      assert.equal(state.saved?.useful?.some((entry) => entry.includes(knownLine)), false)
      assert.equal(state.saved?.dismissed?.some((entry) => entry.includes(knownLine)), false)

      // Ask keeps the composer copy and clears only the adopted note, with no
      // feedback verdict.
      const askLine = "A note asked after desktop adoption."
      await queue("item_3", askLine)
      const composer = (await state.rpc.status({ sessionID: SESSION })).note
      assert.ok(composer)
      assert.deepEqual(await state.rpc.dismiss({ sessionID: SESSION, line: askLine }), { ok: true })
      assert.equal(composer.line, askLine)
      assert.equal((await state.rpc.status({ sessionID: SESSION })).note, undefined)
      assert.equal(state.saved?.useful?.some((entry) => entry.includes(askLine)), false)

      assert.deepEqual(
        fake.state.inboxCancels.map((entry) => entry.inboxID),
        ["item_1", "item_2", "item_3"],
      )
    },
    { options: { every: 2, minMessages: 2 } },
  )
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
  await withMobilePlugin(async ({ fake, state, storage }) => {
    await state.hook({ sessionID: SESSION })
    await until(() => fake.state.forms.length === 1, "the mobile form")
    await until(() => storedForms(storage).length === 1, "the stored mobile form")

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
      await until(() => storedForms(storage).length === 1, "the first stored form")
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

test("both timed-out attempts post nothing and release the lease", async () => {
  let calls = 0
  let notes = 0
  let releaseFirst
  const first = new Promise((resolve) => {
    releaseFirst = resolve
  })

  await withMobilePlugin(
    async ({ fake, state }) => {
      await state.hook({ sessionID: SESSION })
      await until(() => calls === 2, "both timed-out side calls")
      await until(
        async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
        "the side-call timeouts",
      )
      assert.equal(notes, 0)
      assert.equal(fake.state.forms.length, 0)

      // Resolve after the timeouts. The races have already settled, so these
      // late results must not queue a note or create a form.
      releaseFirst(NOTE_RAW)
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(notes, 0, "a late side result must not post a note")
      assert.equal(fake.state.forms.length, 0)

      state.messages.push(...assistantMessages(2))
      await state.hook({ sessionID: SESSION })
      await until(() => calls === 3 && fake.state.forms.length === 1, "the later check")
      assert.equal(notes, 1, "the next check must be able to take the lease")
    },
    {
      options: { every: 2, minMessages: 2, sideCallTimeoutMs: 30 },
      generate: () => {
        calls += 1
        return calls <= 2 ? first : NOTE_RAW
      },
      synthetic: async () => {
        notes += 1
        return { id: "item_1" }
      },
    },
  )
})
