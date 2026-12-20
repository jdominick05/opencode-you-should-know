// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../index.ts"
import { noteKey, pillFor } from "../lib.js"
import {
  SideCallTimeout,
  acquireCheckLease,
  leaseDirectory,
  releaseCheckLease,
} from "../lease.js"
import { SETTINGS_KEY, SETTINGS_VERSION } from "../settings.js"

// Keep the inbox pre-check away from a real local OpenCode service while the
// suite runs. The plugin still exercises the "service unavailable" path.
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-observer-state-"))
const previousStateHome = process.env.XDG_STATE_HOME
process.env.XDG_STATE_HOME = STATE_HOME
test.after(() => {
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
})

const SESSION = "ses_test"
const OTHER = "ses_other"
const NOTE_RAW = [
  "learn: Rotate the signing key before the release.",
  "tag: Heads up",
  "explain:",
  "**Rotate before release**",
  "- The old key stops working at the cutover.",
].join("\n")
const NOTE_LINE = "Rotate the signing key before the release."
const NOTE_RAW_2 = [
  "learn: The mobile bridge reads the inbox before it blocks a check.",
  "tag: You should know",
  "explain:",
  "**Inbox before blocking**",
  "- The check reconciles the pending note.",
].join("\n")
const NOTE_LINE_2 = "The mobile bridge reads the inbox before it blocks a check."

function assistantMessages(count) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant",
    content: [{ type: "text", text: `finished step ${index + 1}` }],
  }))
}

const messages = assistantMessages(8)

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

function sessionRecord(storage, sessionID) {
  return storage.values.get(`session:${encodeURIComponent(sessionID)}`)
}

function desktopRecord(storage, sessionID) {
  return storage.values.get(`desktop-note:${encodeURIComponent(sessionID)}`)
}

function storedLines(storage, field) {
  const state = storage.values.get("state")
  if (field === "useful" || field === "dismissed") {
    const verdict = field === "useful" ? "useful" : "not_useful"
    return (state?.feedback ?? [])
      .filter((entry) => entry.verdict === verdict)
      .sort((a, b) => a.at - b.at)
      .map((entry) => entry.text)
  }
  return state?.[field] ?? []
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

function makeContext({
  hookThrows = false,
  generate,
  options = {},
  initialMessages = messages,
  storage = memoryStorage(),
  prompt,
  sessionParentID,
  modelDefaultError = false,
} = {}) {
  const state = {
    hook: undefined,
    rpc: undefined,
    idle: undefined,
    status: undefined,
    execution: undefined,
    saved: undefined,
    commands: new Map(),
    tools: {},
    modelDefaultCalls: 0,
    syntheticCalls: 0,
    prompts: [],
  }
  let currentMessages = initialMessages
  const ctx = {
    options: { mobileForms: false, ...options },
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
        if (hookThrows) throw new Error("idle hook unavailable")
        state.hook = handler
        return { async dispose() {} }
      },
      async get({ sessionID }) {
        return {
          data: {
            id: sessionID,
            ...(sessionParentID ? { parentID: sessionParentID } : {}),
            location: { directory: "/work/app" },
          },
        }
      },
      async context() {
        return { data: currentMessages }
      },
      async synthetic() {
        state.syntheticCalls += 1
        return { id: "item-1" }
      },
      async prompt(input) {
        if (typeof prompt === "function") return prompt(input)
        state.prompts.push(clone(input))
        return { id: `message_${state.prompts.length}` }
      },
    },
    model: {
      async default() {
        state.modelDefaultCalls += 1
        if (modelDefaultError) throw new Error("no default model")
        return { providerID: "test", id: "model" }
      },
    },
    experimental: {
      generate: {
        text: (...args) => generate(...args),
      },
    },
    event: {
      subscribe({ types = [], signal }) {
        const events = channel()
        if (types.includes("session.idle")) state.idle = events
        if (types.includes("session.status")) state.status = events
        if (types.includes("session.execution.succeeded")) state.execution = events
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
  return {
    ctx,
    state,
    storage,
    setMessages(next) {
      currentMessages = next
    },
  }
}

async function until(predicate, label, attempts = 200) {
  for (let index = 0; index < attempts; index++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`timed out waiting for ${label}`)
}

async function writeLease(sessionID, expiresAt, owner = "stale-owner") {
  const directory = leaseDirectory(sessionID)
  await fs.promises.mkdir(directory, { recursive: true })
  const file = path.join(directory, `${owner}.lease`)
  await fs.promises.writeFile(
    file,
    JSON.stringify({
      owner,
      createdAt: process.hrtime.bigint().toString(),
      expiresAt,
    }),
    "utf8",
  )
  return file
}

function leaseFiles(sessionID) {
  try {
    return fs
      .readdirSync(leaseDirectory(sessionID))
      .filter((name) => name.endsWith(".lease"))
  } catch {
    return []
  }
}

function hasLiveLease(sessionID) {
  const directory = leaseDirectory(sessionID)
  const now = Date.now()
  for (const name of leaseFiles(sessionID)) {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"))
      if (value?.expiresAt > now) return true
    } catch {}
  }
  return false
}

async function removeLease(sessionID) {
  await fs.promises.rm(leaseDirectory(sessionID), { recursive: true, force: true })
}

test("an idle check runs in the background and status reports it", async () => {
  const pending = []
  const { ctx, state } = makeContext({
    generate: () => {
      const call = deferred()
      pending.push(call)
      return call.promise
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: false, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })
    assert.deepEqual(await state.rpc.status({ sessionID: OTHER }), { checking: false, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })

    const hooked = state.hook({ sessionID: SESSION })
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })
    assert.deepEqual(await state.rpc.status({ sessionID: OTHER }), { checking: false, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })

    const outcome = await Promise.race([
      hooked.then(() => "returned"),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 250)),
    ])
    assert.equal(outcome, "returned", "the idle hook must not await the check")

    await until(() => pending.length === 1, "the side call")
    pending[0].resolve("learn: none")
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the check to finish",
    )
  } finally {
    await teardown()
  }
})

test("status reports enabled or paused from the cached setting without polling storage", async () => {
  const storage = memoryStorage({
    [SETTINGS_KEY]: {
      version: SETTINGS_VERSION,
      updatedAt: 1,
      overrides: { enabled: false },
    },
  })
  let settingsReads = 0
  const get = storage.get.bind(storage)
  storage.get = async (key) => {
    if (key === SETTINGS_KEY) settingsReads += 1
    return get(key)
  }

  const { ctx, state } = makeContext({ storage })
  const teardown = await plugin.setup(ctx)
  try {
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), {
      checking: false,
      enabled: false,
      eligible: true,
      afk: false,
      failures: 0,
      skips: 0,
    })

    const before = settingsReads
    await state.rpc.status({ sessionID: SESSION })
    await state.rpc.status({ sessionID: OTHER })
    assert.equal(settingsReads, before, "status must use the in-process enabled value")

    // `/ysk` updates the same instance's cached value immediately.
    const command = state.commands.get("ysk")
    assert.ok(command, "the /ysk command must be registered")
    await command.execute({ sessionID: SESSION, prompt: { text: "enabled on" } })
    const afterOn = await state.rpc.status({ sessionID: SESSION })
    assert.equal(afterOn.checking, false)
    assert.equal(afterOn.enabled, true)
    assert.equal(afterOn.eligible, true)
    assert.equal(afterOn.afk, false)
    assert.equal(afterOn.failures, 0)
    assert.equal(afterOn.skips, 0)
    assert.equal(afterOn.lastCommand?.summary, "enabled on (override).")
    assert.equal(afterOn.lastCommand?.kind, "ok")

    await command.execute({ sessionID: SESSION, prompt: { text: "enabled off" } })
    const afterOff = await state.rpc.status({ sessionID: SESSION })
    assert.equal(afterOff.checking, false)
    assert.equal(afterOff.enabled, false)
    assert.equal(afterOff.eligible, true)
    assert.equal(afterOff.afk, false)
    assert.equal(afterOff.lastCommand?.summary, "enabled off (override).")
    assert.equal(afterOff.lastCommand?.kind, "ok")
  } finally {
    await teardown()
  }
})

test("a second instance status picks up /ysk afk on once without polling settings storage", async () => {
  const storage = memoryStorage()
  let settingsReads = 0
  const baseGet = storage.get.bind(storage)
  storage.get = async (key) => {
    if (key === SETTINGS_KEY) settingsReads += 1
    return baseGet(key)
  }

  const first = makeContext({ storage })
  const second = makeContext({ storage })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const command = first.state.commands.get("ysk")
    await command.execute({ sessionID: SESSION, prompt: { text: "afk on" } })

    const readsBefore = settingsReads
    const status1 = await second.state.rpc.status({ sessionID: SESSION })
    assert.equal(status1.afk, true)
    assert.equal(status1.lastCommand?.summary, "afk on (override).")
    assert.equal(settingsReads, readsBefore + 1, "second instance refreshes settings once for the unseen command")

    const status2 = await second.state.rpc.status({ sessionID: SESSION })
    assert.equal(status2.afk, true)
    assert.equal(settingsReads, readsBefore + 1, "subsequent polls must not re-read settings storage")
  } finally {
    await teardownSecond()
    await teardownFirst()
  }
})

test("status reports in-scope and child sessions as eligible or not eligible", async () => {
  const cases = [
    ["a project outside the allowlist", { projects: ["/work/other"] }],
    ["an excluded project", { exclude: ["/work/app"] }],
  ]
  for (const [label, options] of cases) {
    const { ctx, state } = makeContext({ options })
    const teardown = await plugin.setup(ctx)
    try {
      const status = await state.rpc.status({ sessionID: SESSION })
      assert.equal(status.enabled, true)
      assert.equal(status.eligible, false, label)
    } finally {
      await teardown()
    }
  }

  const child = makeContext({ sessionParentID: "ses_parent" })
  const teardownChild = await plugin.setup(child.ctx)
  try {
    const status = await child.state.rpc.status({ sessionID: SESSION })
    assert.equal(status.enabled, true)
    assert.equal(status.eligible, false, "a child session must not be watched")
  } finally {
    await teardownChild()
  }

  const { ctx, state } = makeContext({ options: { projects: ["/work/app"] } })
  const teardown = await plugin.setup(ctx)
  try {
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), {
      checking: false,
      enabled: true,
      eligible: true,
      afk: false,
      failures: 0,
      skips: 0,
    })
  } finally {
    await teardown()
  }
})

test("status reports a failed check and the next success clears it", async () => {
  let mode = "none"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      if (mode === "throw") throw new Error("side model exploded")
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_check
    await tool.execute({}, { sessionID: SESSION })

    const first = await state.rpc.status({ sessionID: SESSION })
    assert.equal(first.failures, 0)
    assert.equal(typeof first.lastSuccessAt, "number")
    assert.equal(first.lastErrorAt, undefined)
    assert.equal(first.lastError, undefined)
    const successAt = first.lastSuccessAt

    mode = "throw"
    await tool.execute({}, { sessionID: SESSION })
    const failed = await state.rpc.status({ sessionID: SESSION })
    assert.equal(failed.failures, 1)
    assert.equal(failed.lastSuccessAt, successAt, "a failure keeps the previous success timestamp")
    assert.equal(typeof failed.lastErrorAt, "number")
    assert.match(failed.lastError, /side model exploded/)
    assert.equal(sessionRecord(storage, SESSION)?.checks, 2, "the failed attempt still counts")
    assert.equal(typeof sessionRecord(storage, SESSION)?.lastCheckAt, "number")

    mode = "none"
    await tool.execute({}, { sessionID: SESSION })
    const recovered = await state.rpc.status({ sessionID: SESSION })
    assert.equal(recovered.failures, 0)
    assert.equal(recovered.lastErrorAt, undefined)
    assert.equal(recovered.lastError, undefined)
    assert.ok(recovered.lastSuccessAt >= successAt)
    assert.equal(sessionRecord(storage, SESSION)?.failures, 0)
    assert.equal(sessionRecord(storage, SESSION)?.lastErrorAt, undefined)
  } finally {
    await teardown()
    await removeLease(SESSION)
  }
})

test("a check with no usable model records a no-model skip", async () => {
  const { ctx, state, storage } = makeContext({
    modelDefaultError: true,
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
    const status = await state.rpc.status({ sessionID: SESSION })
    assert.equal(status.failures, 0)
    assert.equal(status.skips, 1)
    assert.equal(typeof status.lastSkipAt, "number")
    assert.equal(status.skipReason, "no-model")
    assert.equal(status.lastSuccessAt, undefined)
    assert.equal(status.lastErrorAt, undefined)
    assert.equal(status.lastError, undefined)
    assert.equal(
      pillFor(null, false, status.enabled, true, status.eligible, false, status.skipReason)?.label,
      "You should know \u00b7 observer unavailable",
    )
    assert.equal(sessionRecord(storage, SESSION)?.checks, 1, "the attempt still counts")
    assert.equal(sessionRecord(storage, SESSION)?.skips, 1)
    assert.equal(sessionRecord(storage, SESSION)?.skipReason, "no-model")
  } finally {
    await teardown()
    await removeLease(SESSION)
  }
})

test("an empty transcript records a no-context skip and the next success clears it", async () => {
  const { ctx, state, storage, setMessages } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: [],
    generate: async () => "learn: none",
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_check
    await tool.execute({}, { sessionID: SESSION })
    const skipped = await state.rpc.status({ sessionID: SESSION })
    assert.equal(skipped.failures, 0)
    assert.equal(skipped.skips, 1)
    assert.equal(skipped.skipReason, "no-context")
    assert.equal(typeof skipped.lastSkipAt, "number")
    assert.equal(skipped.lastSuccessAt, undefined)
    assert.equal(
      pillFor(null, false, skipped.enabled, true, skipped.eligible, false, skipped.skipReason)
        ?.label,
      "You should know \u00b7 waiting for context",
    )

    setMessages(messages)
    await tool.execute({}, { sessionID: SESSION })
    const recovered = await state.rpc.status({ sessionID: SESSION })
    assert.equal(recovered.failures, 0)
    assert.equal(recovered.skips, 0)
    assert.equal(recovered.skipReason, undefined)
    assert.equal(recovered.lastSkipAt, undefined)
    assert.equal(typeof recovered.lastSuccessAt, "number")
    assert.equal(
      pillFor(
        null,
        false,
        recovered.enabled,
        true,
        recovered.eligible,
        false,
        "",
      )?.label,
      "You should know \u00b7 watching",
    )
    assert.equal(sessionRecord(storage, SESSION)?.skips, 0)
    assert.equal(sessionRecord(storage, SESSION)?.lastSkipAt, undefined)
  } finally {
    await teardown()
    await removeLease(SESSION)
  }
})

test("a failure after a skip is reported as failed and a success clears both", async () => {
  let mode = "none"
  const { ctx, state, setMessages } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: [],
    generate: async () => {
      if (mode === "throw") throw new Error("failure after skip")
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_check
    await tool.execute({}, { sessionID: SESSION })
    const skipped = await state.rpc.status({ sessionID: SESSION })
    assert.equal(skipped.skips, 1)
    assert.equal(skipped.skipReason, "no-context")

    setMessages(messages)
    mode = "throw"
    await tool.execute({}, { sessionID: SESSION })
    const failed = await state.rpc.status({ sessionID: SESSION })
    assert.equal(failed.failures, 1)
    assert.equal(typeof failed.lastErrorAt, "number")
    assert.match(failed.lastError, /failure after skip/)
    assert.equal(failed.skips, 1, "the older skip is kept but failure wins")
    assert.equal(
      pillFor(null, false, failed.enabled, true, failed.eligible, true, failed.skipReason)?.label,
      "You should know \u00b7 check failed",
    )

    mode = "none"
    await tool.execute({}, { sessionID: SESSION })
    const recovered = await state.rpc.status({ sessionID: SESSION })
    assert.equal(recovered.failures, 0)
    assert.equal(recovered.skips, 0)
    assert.equal(recovered.skipReason, undefined)
    assert.equal(recovered.lastSkipAt, undefined)
    assert.equal(typeof recovered.lastSuccessAt, "number")
  } finally {
    await teardown()
    await removeLease(SESSION)
  }
})

test("a second instance sees a check failure and recovery from shared storage", async () => {
  const sessionID = "ses_status_shared_outcome"
  const storage = memoryStorage()
  let mode = "throw"
  const generate = async () => {
    if (mode === "throw") throw new Error("shared side model failure")
    return "learn: none"
  }
  const outcomeFailed = (status) =>
    status.failures > 0 || (status.lastErrorAt ?? 0) > (status.lastSuccessAt ?? 0)

  const first = makeContext({ storage, options: { every: 2, minMessages: 2 }, generate })
  const second = makeContext({ storage, options: { every: 2, minMessages: 2 }, generate })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    // Cache a default record in the second instance before the other writes.
    const initial = await second.state.rpc.status({ sessionID })
    assert.equal(initial.failures, 0)

    await first.state.tools.you_should_know_check.execute({}, { sessionID })
    const failed = await second.state.rpc.status({ sessionID })
    assert.equal(failed.enabled, true)
    assert.equal(failed.eligible, true)
    assert.equal(failed.failures, 1)
    assert.equal(typeof failed.lastErrorAt, "number")
    assert.match(failed.lastError, /shared side model failure/)
    assert.equal(
      pillFor(null, false, failed.enabled, true, failed.eligible, outcomeFailed(failed))?.label,
      "You should know \u00b7 check failed",
    )

    mode = "none"
    await first.state.tools.you_should_know_check.execute({}, { sessionID })
    const recovered = await second.state.rpc.status({ sessionID })
    assert.equal(recovered.enabled, true)
    assert.equal(recovered.eligible, true)
    assert.equal(recovered.failures, 0)
    assert.equal(recovered.lastErrorAt, undefined)
    assert.equal(recovered.lastError, undefined)
    assert.equal(
      pillFor(null, false, recovered.enabled, true, recovered.eligible, outcomeFailed(recovered))
        ?.label,
      "You should know \u00b7 watching",
    )
  } finally {
    await teardownSecond()
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("a second instance sees a skip and recovery from shared storage", async () => {
  const sessionID = "ses_status_shared_skip"
  const storage = memoryStorage()
  const first = makeContext({
    storage,
    options: { every: 2, minMessages: 2 },
    initialMessages: [],
    generate: async () => "learn: none",
  })
  const second = makeContext({
    storage,
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
  })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const initial = await second.state.rpc.status({ sessionID })
    assert.equal(initial.skips, 0)

    await first.state.tools.you_should_know_check.execute({}, { sessionID })
    const skipped = await second.state.rpc.status({ sessionID })
    assert.equal(skipped.enabled, true)
    assert.equal(skipped.eligible, true)
    assert.equal(skipped.failures, 0)
    assert.equal(skipped.skips, 1)
    assert.equal(skipped.skipReason, "no-context")
    assert.equal(typeof skipped.lastSkipAt, "number")
    assert.equal(
      pillFor(null, false, skipped.enabled, true, skipped.eligible, false, skipped.skipReason)
        ?.label,
      "You should know \u00b7 waiting for context",
    )

    first.setMessages(messages)
    await first.state.tools.you_should_know_check.execute({}, { sessionID })
    const recovered = await second.state.rpc.status({ sessionID })
    assert.equal(recovered.enabled, true)
    assert.equal(recovered.eligible, true)
    assert.equal(recovered.failures, 0)
    assert.equal(recovered.skips, 0)
    assert.equal(recovered.lastSkipAt, undefined)
    assert.equal(recovered.skipReason, undefined)
    assert.equal(typeof recovered.lastSuccessAt, "number")
    assert.equal(
      pillFor(null, false, recovered.enabled, true, recovered.eligible, false, "")?.label,
      "You should know \u00b7 watching",
    )
  } finally {
    await teardownSecond()
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("a failed check still clears checking", async () => {
  const { ctx, state } = makeContext({
    generate: () => Promise.reject(new Error("side model failed")),
  })
  const teardown = await plugin.setup(ctx)
  try {
    const hooked = state.hook({ sessionID: SESSION })
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })
    await hooked
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the failed check to clear",
    )
  } finally {
    await teardown()
  }
})

test("a configured observer model is passed to the side call, not the session model", async () => {
  const models = []
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, observerModel: "demo/observer" },
    generate: (input) => {
      models.push(clone(input.model))
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID: SESSION })
    await until(() => models.length === 1, "the configured-model side call")
    assert.deepEqual(models[0], { providerID: "demo", id: "observer" })
    assert.equal(state.modelDefaultCalls, 0, "the session/default model must not be looked up")
  } finally {
    await teardown()
  }
})

test("an unset observer model uses the session model", async () => {
  const models = []
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: (input) => {
      models.push(clone(input.model))
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID: SESSION })
    await until(() => models.length === 1, "the session-model side call")
    assert.deepEqual(models[0], { providerID: "test", id: "model" })
    assert.equal(state.modelDefaultCalls, 1)
  } finally {
    await teardown()
  }
})

test("an invalid observer model in config falls back to the session model", async () => {
  const models = []
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, observerModel: "not-a-model" },
    generate: (input) => {
      models.push(clone(input.model))
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID: SESSION })
    await until(() => models.length === 1, "the fallback side call")
    assert.deepEqual(models[0], { providerID: "test", id: "model" })
    assert.equal(state.modelDefaultCalls, 1)
  } finally {
    await teardown()
  }
})

test("a configured observer model failure retries the same model, not the session model", async () => {
  let calls = 0
  const models = []
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, observerModel: "demo/observer" },
    generate: async (input) => {
      calls += 1
      models.push(clone(input.model))
      throw new Error("configured model failed")
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const result = await state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
    assert.equal(result.content, "Nothing cleared the bar right now.")
    assert.equal(calls, 2)
    assert.deepEqual(models[0], { providerID: "demo", id: "observer" })
    assert.deepEqual(models[1], { providerID: "demo", id: "observer" })
    assert.equal(state.modelDefaultCalls, 0, "a failure must not fall back to the session model")
    assert.equal(state.syntheticCalls, 0, "a failed configured call must post no note")
  } finally {
    await teardown()
  }
})

test("a primary timeout releases the lease and the fallback gets a fresh one", async () => {
  const sessionID = "ses_retry_fresh_lease"
  const models = []
  const leaseNames = []
  const startedAt = []
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, sideCallTimeoutMs: 40 },
    generate: (input) => {
      calls += 1
      models.push(clone(input.model))
      leaseNames.push(leaseFiles(sessionID).join(","))
      startedAt.push(Date.now())
      if (calls === 1) return new Promise(() => {})
      return NOTE_RAW
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.checking === false && calls === 2
    }, "the fallback check")

    assert.equal(calls, 2)
    assert.deepEqual(models[0], models[1], "the fallback retries the same model")
    assert.notEqual(leaseNames[0], "", "the primary must hold a lease")
    assert.notEqual(leaseNames[1], "", "the fallback must hold a fresh lease")
    assert.notEqual(leaseNames[0], leaseNames[1], "the fallback lease must be reacquired")
    assert.ok(
      startedAt[1] - startedAt[0] >= 30,
      "the primary must use its full timeout before the fallback",
    )
    const status = await state.rpc.status({ sessionID })
    assert.equal(status.failures, 0)
    assert.equal(typeof status.lastSuccessAt, "number")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("both side-call attempts can time out and record one failure", async () => {
  const sessionID = "ses_retry_both_timeout"
  let calls = 0
  const startedAt = []
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, sideCallTimeoutMs: 30 },
    generate: () => {
      calls += 1
      startedAt.push(Date.now())
      return new Promise(() => {})
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      async () => {
        const status = await state.rpc.status({ sessionID })
        return status.checking === false && status.failures === 1
      },
      "both timed-out attempts",
    )
    assert.equal(calls, 2)
    assert.ok(startedAt[1] - startedAt[0] >= 20, "the fallback got its own timeout budget")
    const status = await state.rpc.status({ sessionID })
    assert.equal(status.lastSuccessAt, undefined)
    assert.equal(typeof status.lastErrorAt, "number")
    assert.match(status.lastError, /side call timed out/)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a failed fallback lease reacquisition records a failure without another call", async () => {
  const sessionID = "ses_retry_no_lease"
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, sideCallTimeoutMs: 40 },
    generate: async () => {
      calls += 1
      if (calls === 1) {
        // Keep a live contender behind the primary's release so the fresh
        // fallback lease cannot be acquired.
        await writeLease(sessionID, Date.now() + 60_000, "blocker")
      }
      return new Promise(() => {})
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      async () => {
        const status = await state.rpc.status({ sessionID })
        return status.checking === false && status.failures === 1
      },
      "the failed lease reacquisition",
    )
    assert.equal(calls, 1, "the fallback must not run on the stale lease")
    const status = await state.rpc.status({ sessionID })
    assert.match(status.lastError, /fallback lease unavailable/)
    assert.equal(hasLiveLease(sessionID), true, "the blocker lease is still live")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a second instance does not duplicate a check during the lease gap", async () => {
  const sessionID = "ses_retry_gap"
  const storage = memoryStorage()
  const primary = deferred()
  let firstCalls = 0
  let secondCalls = 0
  const first = makeContext({
    storage,
    options: { every: 2, minMessages: 2, sideCallTimeoutMs: 5_000 },
    generate: () => {
      firstCalls += 1
      return primary.promise
    },
  })
  const second = makeContext({
    storage,
    options: { every: 2, minMessages: 2, sideCallTimeoutMs: 5_000 },
    generate: async () => {
      secondCalls += 1
      return "learn: none"
    },
  })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    await first.state.hook({ sessionID })
    await until(() => firstCalls === 1, "the primary side call")

    // Simulate the release half of the release/reacquire gap. The attempt has
    // already persisted lastAssistant and lastCheckAt before the side call.
    await removeLease(sessionID)
    await second.state.hook({ sessionID })
    await until(
      async () => (await second.state.rpc.status({ sessionID })).checking === false,
      "the second check",
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(secondCalls, 0, "the second instance must not duplicate the side call")
    assert.equal(sessionRecord(storage, sessionID)?.checks, 1)

    primary.resolve("learn: none")
    await until(
      async () => (await first.state.rpc.status({ sessionID })).checking === false,
      "the first check",
    )
  } finally {
    await teardownSecond()
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("a primary success skips the fallback", async () => {
  const sessionID = "ses_retry_primary_ok"
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, sideCallTimeoutMs: 40 },
    generate: () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the primary success",
    )
    assert.equal(calls, 1)
    const status = await state.rpc.status({ sessionID })
    assert.equal(status.failures, 0)
    assert.equal(typeof status.lastSuccessAt, "number")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a configured fallback model is used only after a primary timeout", async () => {
  const sessionID = "ses_retry_fallback_model"
  const models = []
  let calls = 0
  const { ctx, state } = makeContext({
    options: {
      every: 2,
      minMessages: 2,
      sideCallTimeoutMs: 40,
      observerModel: "primary/model",
      observerFallbackModel: { providerID: "backup", id: "model", variant: "fast" },
    },
    generate: (input) => {
      calls += 1
      models.push(clone(input.model))
      if (calls === 1) return new Promise(() => {})
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.checking === false && calls === 2
    }, "the configured fallback")
    assert.deepEqual(models[0], { providerID: "primary", id: "model" })
    assert.deepEqual(models[1], { providerID: "backup", id: "model", variant: "fast" })
    const status = await state.rpc.status({ sessionID })
    assert.equal(status.failures, 0)
    assert.equal(typeof status.lastSuccessAt, "number")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the maximum 119s per-attempt budget is accepted and reused for the fallback", async () => {
  const sessionID = "ses_retry_max_budget"
  const models = []
  let calls = 0
  const { ctx, state } = makeContext({
    options: {
      every: 2,
      minMessages: 2,
      sideCallTimeoutMs: 119_000,
      observerModel: "primary/model",
    },
    generate: (input) => {
      calls += 1
      models.push(clone(input.model))
      if (calls === 1) throw new SideCallTimeout()
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.checking === false && calls === 2
    }, "the 119s-budget fallback")
    assert.deepEqual(models[0], { providerID: "primary", id: "model" })
    assert.deepEqual(models[1], { providerID: "primary", id: "model" })
    const status = await state.rpc.status({ sessionID })
    assert.equal(status.failures, 0)
    assert.equal(typeof status.lastSuccessAt, "number")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a compacted context resets the cadence instead of blocking it", async () => {
  let calls = 0
  const { ctx, state, storage, setMessages } = makeContext({
    options: { every: 3, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID: SESSION })
    await until(
      () => calls === 1 && sessionRecord(storage, SESSION)?.lastAssistant === 8,
      "the first check and its high-water mark",
    )
    // Let the first check release the lease before starting the next one.
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the first check to finish",
    )

    // Compaction shrank the transcript from 8 assistant messages to 4. The
    // persisted mark is still 8, so the raw difference is negative.
    setMessages(messages.slice(0, 4))
    await state.hook({ sessionID: SESSION })
    await until(() => calls === 2, "the check after compaction")
    await until(
      () => sessionRecord(storage, SESSION)?.lastAssistant === 4,
      "the reset high-water mark",
    )
  } finally {
    await teardown()
  }
})

test("the event fallback schedules checks without awaiting them", async () => {
  const pending = []
  const { ctx, state } = makeContext({
    hookThrows: true,
    generate: () => {
      const call = deferred()
      pending.push(call)
      return call.promise
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await until(() => Boolean(state.idle), "the idle subscription")

    state.idle.push({ type: "session.idle", data: { sessionID: SESSION } })
    await until(() => pending.length === 1, "the first side call")
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })

    // If the subscription awaited the first check, this event could not start
    // a second one while the first side call is still pending.
    state.idle.push({ type: "session.idle", data: { sessionID: OTHER } })
    await until(() => pending.length === 2, "the second side call")
    assert.deepEqual(await state.rpc.status({ sessionID: OTHER }), { checking: true, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })

    pending[0].resolve("learn: none")
    pending[1].resolve("learn: none")
    await until(async () => {
      const first = await state.rpc.status({ sessionID: SESSION })
      const second = await state.rpc.status({ sessionID: OTHER })
      return !first.checking && !second.checking
    }, "both checks to finish")
  } finally {
    await teardown()
  }
})

test("a public idle event triggers a check when the hook registers", async () => {
  let calls = 0
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    assert.equal(typeof state.hook, "function", "the compatibility hook must register")
    await until(() => Boolean(state.idle), "the idle event subscription")
    assert.ok(state.status, "the status event subscription must exist beside the hook")
    assert.ok(state.execution, "the execution event subscription must exist beside the hook")

    state.idle.push({ type: "session.idle", data: { sessionID: SESSION } })
    await until(
      () => calls === 1 && sessionRecord(storage, SESSION)?.checks === 1,
      "the event-triggered check",
    )
  } finally {
    await teardown()
  }
})

test("session.status only triggers a check when its status is idle", async () => {
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await until(() => Boolean(state.status), "the status event subscription")

    state.status.push({
      type: "session.status",
      data: { sessionID: SESSION, status: { type: "busy" } },
    })
    state.status.push({
      type: "session.status",
      data: { sessionID: SESSION, status: { type: "retry" } },
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(calls, 0, "busy and retry statuses must not start a check")

    state.status.push({
      type: "session.status",
      data: { sessionID: SESSION, status: { type: "idle" } },
    })
    await until(() => calls === 1, "the idle-status check")
  } finally {
    await teardown()
  }
})

test("session.execution.succeeded triggers a check when the hook registers", async () => {
  let calls = 0
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    assert.equal(typeof state.hook, "function", "the compatibility hook must register")
    await until(() => Boolean(state.execution), "the execution event subscription")

    state.execution.push({
      type: "session.execution.succeeded",
      data: { sessionID: SESSION },
    })
    await until(
      () => calls === 1 && sessionRecord(storage, SESSION)?.checks === 1,
      "the execution-triggered check",
    )
  } finally {
    await teardown()
  }
})

test("session.execution.started does not trigger a check", async () => {
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await until(() => Boolean(state.execution), "the execution event subscription")

    state.execution.push({
      type: "session.execution.started",
      data: { sessionID: SESSION },
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(calls, 0, "an execution start must not start a check")
  } finally {
    await teardown()
  }
})

test("the idle hook and a public idle event share one check", async () => {
  const pending = []
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: () => {
      const call = deferred()
      pending.push(call)
      return call.promise
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await until(() => Boolean(state.idle), "the idle event subscription")

    // The hook starts the check synchronously, so the pending side call holds
    // the checking lease when the event for the same idle arrives.
    const hooked = state.hook({ sessionID: SESSION })
    state.idle.push({ type: "session.idle", data: { sessionID: SESSION } })
    await until(() => pending.length === 1, "the one side call")
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(pending.length, 1, "the hook and event must not make two side calls")
    assert.equal(sessionRecord(storage, SESSION)?.checks, 1)
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })

    pending[0].resolve("learn: none")
    await hooked
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the shared check to finish",
    )
    assert.equal(sessionRecord(storage, SESSION)?.checks, 1)
  } finally {
    await teardown()
  }
})

test("the idle hook and session.execution.succeeded share one check", async () => {
  const pending = []
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: () => {
      const call = deferred()
      pending.push(call)
      return call.promise
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await until(() => Boolean(state.execution), "the execution event subscription")

    // The hook starts the check synchronously, so the pending side call holds
    // the checking lease when the event for the same turn arrives.
    const hooked = state.hook({ sessionID: SESSION })
    state.execution.push({
      type: "session.execution.succeeded",
      data: { sessionID: SESSION },
    })
    await until(() => pending.length === 1, "the one side call")
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(pending.length, 1, "the hook and execution event must not make two side calls")
    assert.equal(sessionRecord(storage, SESSION)?.checks, 1)
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true, enabled: true, eligible: true, afk: false, failures: 0, skips: 0 })

    pending[0].resolve("learn: none")
    await hooked
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the shared check to finish",
    )
    assert.equal(sessionRecord(storage, SESSION)?.checks, 1)
  } finally {
    await teardown()
  }
})

test("an unlimited session passes 20 checks", async () => {
  let calls = 0
  const { ctx, state, storage, setMessages } = makeContext({
    options: { every: 2, minMessages: 2, maxChecks: 0 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    for (let count = 2; count <= 42; count += 2) {
      setMessages(assistantMessages(count))
      await state.hook({ sessionID: SESSION })
      await until(() => calls === count / 2, `check ${count / 2}`)
      await until(
        async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
        `check ${count / 2} to finish`,
      )
    }
    assert.equal(calls, 21, "more than 20 checks must run when maxChecks is 0")
    assert.equal(sessionRecord(storage, SESSION)?.checks, 21)
  } finally {
    await teardown()
  }
})

test("a positive maxChecks still stops the session", async () => {
  let calls = 0
  const { ctx, state, storage, setMessages } = makeContext({
    options: { every: 2, minMessages: 2, maxChecks: 20 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    for (let count = 2; count <= 42; count += 2) {
      setMessages(assistantMessages(count))
      await state.hook({ sessionID: SESSION })
      const expected = Math.min(count / 2, 20)
      await until(() => calls === expected, `check ${expected}`)
      await until(
        async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
        `check ${expected} to finish`,
      )
    }
    assert.equal(calls, 20)
    assert.equal(sessionRecord(storage, SESSION)?.checks, 20)

    setMessages(assistantMessages(44))
    await state.hook({ sessionID: SESSION })
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the capped check to finish",
    )
    assert.equal(calls, 20, "a positive cap must stop the next check")
    assert.equal(sessionRecord(storage, SESSION)?.checks, 20)
  } finally {
    await teardown()
  }
})

test("a stale instance cannot roll back session progress or reset the budget", async () => {
  const storage = memoryStorage()
  let calls = 0
  const generate = async () => {
    calls += 1
    return "learn: none"
  }
  const options = { every: 2, minMessages: 2, maxChecks: 2 }
  const first = makeContext({ generate, options, storage })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.hook({ sessionID: SESSION })
    await until(
      () => calls === 1 && sessionRecord(storage, SESSION)?.checks === 1,
      "the first session check",
    )
    await until(
      async () => (await first.state.rpc.status({ sessionID: SESSION })).checking === false,
      "the first session check to finish",
    )

    // This instance loaded `checks: 1` and keeps that snapshot in memory.
    const second = makeContext({ generate, options, storage })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      first.setMessages([...messages, ...messages.slice(0, 2)])
      await first.state.hook({ sessionID: SESSION })
      await until(
        () => calls === 2 && sessionRecord(storage, SESSION)?.checks === 2,
        "the newer session check",
      )

      // The stale instance persists its own session. It must not overwrite
      // session A or remove it from storage.
      await second.state.hook({ sessionID: OTHER })
      await until(
        () => calls === 3 && sessionRecord(storage, OTHER)?.checks === 1,
        "the stale instance's session",
      )
      assert.equal(sessionRecord(storage, SESSION)?.checks, 2, "session A progress must survive")
      assert.equal(sessionRecord(storage, SESSION)?.lastAssistant, 10)
      assert.equal(sessionRecord(storage, OTHER)?.checks, 1)

      // The cap is per session, not per plugin instance: a second instance
      // must see the 2/2 budget instead of spending two more checks.
      second.setMessages([...messages, ...messages.slice(0, 4)])
      await second.state.hook({ sessionID: SESSION })
      await until(
        async () => (await second.state.rpc.status({ sessionID: SESSION })).checking === false,
        "the budget-limited check",
      )
      assert.equal(calls, 3, "maxChecks must remain one budget across instances")
      assert.equal(sessionRecord(storage, SESSION)?.checks, 2)
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
  }
})

test("a stale instance write keeps known and seen entries", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, maxChecks: 20 }
  const first = makeContext({
    options,
    storage,
    generate: async () => NOTE_RAW,
  })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    // Loaded before the first check, so its known/seen lists are empty.
    const second = makeContext({
      options,
      storage,
      generate: async () => NOTE_RAW_2,
    })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      await first.state.hook({ sessionID: SESSION })
      await until(
        () => storedLines(storage, "seen").some((line) => line.includes("Rotate the signing key")),
        "the first seen note",
      )

      const knownLine = "Deployments need the maintenance window."
      await first.state.rpc.markKnown({ line: knownLine })
      await until(
        () => storedLines(storage, "known").includes(knownLine),
        "the known line",
      )

      await second.state.hook({ sessionID: OTHER })
      await until(
        () =>
          sessionRecord(storage, OTHER)?.checks === 1 &&
          storedLines(storage, "seen").some((line) => line.includes("mobile bridge")),
        "the stale instance's note",
      )

      assert.equal(
        storedLines(storage, "seen").some((line) => line.includes("Rotate the signing key")),
        true,
        "the earlier seen entry must survive",
      )
      assert.equal(
        storedLines(storage, "seen").some((line) => line.includes("mobile bridge")),
        true,
      )
      assert.equal(
        storedLines(storage, "known").includes(knownLine),
        true,
        "the earlier known entry must survive",
      )
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
  }
})

test("a live lease makes a second instance skip the check", async () => {
  const sessionID = "ses_lease_live"
  let calls = 0
  const live = await acquireCheckLease(sessionID)
  assert.ok(live)
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the skipped check",
    )
    assert.equal(calls, 0, "a live lease must stop the side call")
    assert.equal(hasLiveLease(sessionID), true, "the other lease must survive")
  } finally {
    await teardown()
    await releaseCheckLease(live)
    await removeLease(sessionID)
  }
})

test("an expired lease is reclaimed and released", async () => {
  const sessionID = "ses_lease_expired"
  await writeLease(sessionID, Date.now() - 60_000)
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => calls === 1, "the reclaimed check")
    await until(() => leaseFiles(sessionID).length === 0, "the released reclaimed lease")
    assert.equal(calls, 1)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the lease is released when the side model fails", async () => {
  const sessionID = "ses_lease_failure"
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      throw new Error("side model failed")
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the failed check",
    )
    assert.equal(calls, 2)
    assert.equal(hasLiveLease(sessionID), false, "a failure must release the lease")
    const again = await acquireCheckLease(sessionID)
    assert.ok(again, "the next check must be able to take the lease")
    await releaseCheckLease(again)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the lease is released after an early cap return", async () => {
  const sessionID = "ses_lease_cap"
  let calls = 0
  const { ctx, state, storage, setMessages } = makeContext({
    options: { every: 2, minMessages: 2, maxChecks: 1 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      () => calls === 1 && sessionRecord(storage, sessionID)?.checks === 1,
      "the first check",
    )
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the first check to finish",
    )
    setMessages([...messages, ...messages.slice(0, 2)])
    await state.hook({ sessionID })
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the capped check",
    )
    assert.equal(calls, 1)
    assert.equal(hasLiveLease(sessionID), false, "a cap return must release the lease")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the lease is released after an early cadence return", async () => {
  const sessionID = "ses_lease_cadence"
  let calls = 0
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 100 },
    generate: async () => {
      calls += 1
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the cadence return",
    )
    assert.equal(calls, 0)
    assert.equal(
      hasLiveLease(sessionID),
      false,
      "a cadence return must release the lease",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("AFK on sends one main-agent prompt and no synthetic note", async () => {
  const sessionID = "ses_afk_on"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the AFK check to finish",
    )

    assert.equal(state.prompts.length, 1, "AFK must send exactly one prompt")
    assert.equal(state.prompts[0].sessionID, sessionID)
    const text = state.prompts[0].text
    assert.match(text, /Heads up/)
    assert.ok(text.includes(NOTE_LINE), "the note line must be in the prompt")
    assert.match(text, /old key stops working/)
    assert.match(text, /you_should_know_mark_known/)
    assert.equal(state.syntheticCalls, 0, "AFK must not post a synthetic inbox note")
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the persisted seen line")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("AFK off keeps the synthetic note path unchanged", async () => {
  const sessionID = "ses_afk_off"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: false },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.syntheticCalls === 1, "the synthetic note")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the standard check to finish",
    )
    assert.equal(state.prompts.length, 0, "AFK off must not prompt the main agent")
    assert.equal(state.syntheticCalls, 1)
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the persisted seen line")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a failed AFK prompt falls back to the synthetic note", async () => {
  const sessionID = "ses_afk_fallback"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
    prompt: async () => {
      throw new Error("prompt unavailable")
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.syntheticCalls === 1, "the synthetic fallback")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the fallback check to finish",
    )
    assert.equal(state.prompts.length, 0)
    assert.equal(state.syntheticCalls, 1, "a failed prompt must not lose the note")
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the persisted seen line")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("mark_known after an AFK prompt moves the line from seen to known", async () => {
  const sessionID = "ses_afk_known"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the seen line")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the AFK check to finish",
    )

    const tool = state.tools.you_should_know_mark_known
    assert.ok(tool, "the main agent must have the mark-known tool")
    await tool.execute({ line: NOTE_LINE }, { sessionID })

    await until(() => storedLines(storage, "known").includes(NOTE_LINE), "the known line")
    assert.equal(
      storedLines(storage, "seen").some((line) => line === NOTE_LINE),
      false,
      "mark_known must remove the line from seen",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the AFK prompt carries a note id and mark_known resolves it without a line", async () => {
  const sessionID = "ses_afk_id_known"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the seen line")

    const text = state.prompts[0].text
    assert.match(text, /^note id: n1-[a-z0-9]+$/m)
    const id = text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.match(id, /^n1-[a-z0-9]+$/, "the first AFK id of the session is generation-tagged")

    const result = await state.tools.you_should_know_mark_known.execute({ id }, { sessionID })
    assert.match(result.content, new RegExp(`Noted as known: ${NOTE_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
    await until(() => storedLines(storage, "known").includes(NOTE_LINE), "the known line")
    assert.equal(
      storedLines(storage, "seen").some((line) => line === NOTE_LINE),
      false,
      "mark_known by id must remove the mapped line from seen",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("feedback by AFK id resolves the mapped line and preserves its tag", async () => {
  const sessionID = "ses_afk_id_feedback"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    const id = state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(id, "the AFK prompt must carry a note id")

    const tool = state.tools.you_should_know_feedback
    const useful = await tool.execute({ id, verdict: "useful" }, { sessionID })
    assert.match(useful.content, /Recorded useful:/)
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the useful example with the mapped tag",
    )

    await tool.execute({ id, verdict: "not_useful" }, { sessionID })
    await until(
      () => storedLines(storage, "dismissed").includes(`Heads up: ${NOTE_LINE}`),
      "the dismissed example with the mapped tag",
    )
    assert.deepEqual(storedLines(storage, "useful"), [])

    const knownUseful = await tool.execute({ id, verdict: "known_useful" }, { sessionID })
    assert.match(knownUseful.content, /Recorded known_useful:/)
    await until(() => storedLines(storage, "known").includes(NOTE_LINE), "the known line")
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the known_useful example coexisting with known",
    )
    assert.deepEqual(storedLines(storage, "dismissed"), [])
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("an unknown AFK note id is refused by both tools and records nothing", async () => {
  const sessionID = "ses_afk_id_unknown"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the seen line")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the AFK check to finish",
    )
    const before = clone(storage.values.get("state") ?? {})

    const known = await state.tools.you_should_know_mark_known.execute({ id: "n999-g999" }, { sessionID })
    assert.match(known.content, /Unknown note id "n999-g999"/)
    assert.match(known.content, /nothing was recorded/)
    const feedback = await state.tools.you_should_know_feedback.execute(
      { id: "n999-g999", verdict: "useful" },
      { sessionID },
    )
    assert.match(feedback.content, /Unknown note id "n999-g999"/)
    assert.match(feedback.content, /nothing was recorded/)

    const neither = await state.tools.you_should_know_mark_known.execute({}, { sessionID })
    assert.match(neither.content, /Nothing to record/)
    const neitherFeedback = await state.tools.you_should_know_feedback.execute(
      { verdict: "useful" },
      { sessionID },
    )
    assert.match(neitherFeedback.content, /Nothing to record/)

    const after = storage.values.get("state") ?? {}
    assert.deepEqual(after.known ?? [], before.known ?? [])
    assert.deepEqual(after.feedback ?? [], before.feedback ?? [])
    assert.deepEqual(storedLines(storage, "useful"), [])

    // The line fallback still records after an unknown-id refusal.
    await state.tools.you_should_know_feedback.execute(
      { line: NOTE_LINE, verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the line-fallback useful example",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

function storedAfkNoteIdEntries(storage) {
  return storage.values.get("afk-note-ids")?.entries ?? []
}

// Mirrors the server-side AFK id-map key (#135): SHA-256 hex of the
// normalized line. Tests may use `node:crypto`; `lib.js` must not.
function afkKey(line) {
  return createHash("sha256").update(noteKey(line)).digest("hex")
}

test("an AFK note id issued by one instance resolves through another instance sharing storage", async () => {
  const sessionID = "ses_afk_id_cross_instance"
  const storage = memoryStorage()
  const first = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardownFirst = await plugin.setup(first.ctx)
  let teardownSecond
  try {
    await first.state.hook({ sessionID })
    await until(() => first.state.prompts.length === 1, "the AFK prompt from the first instance")
    const id = first.state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(id, "the AFK prompt must carry a note id")
    await until(
      () => storedAfkNoteIdEntries(storage).some((entry) => entry.id === id && entry.sessionID === sessionID),
      "the persisted AFK note id",
    )
    const persistedEntry = storedAfkNoteIdEntries(storage).find((entry) => entry.id === id)
    assert.deepEqual(
      persistedEntry,
      { id, sessionID, key: afkKey(NOTE_LINE), tag: "Heads up", at: storedAfkNoteIdEntries(storage)[0].at },
      "the persisted entry carries only the hash key and tag, no note text",
    )
    assert.deepEqual(Object.keys(persistedEntry).sort(), ["at", "id", "key", "sessionID", "tag"])
    assert.equal(
      JSON.stringify(storage.values.get("afk-note-ids")).includes(NOTE_LINE),
      false,
      "the serialized afk-note-ids map contains no note text",
    )
    await until(
      async () => (await first.state.rpc.status({ sessionID })).checking === false,
      "the first instance check to finish",
    )

    // A second live instance over the same storage has its own empty
    // in-memory registry, so resolution must come from the persisted map.
    const second = makeContext({
      storage,
      options: { every: 2, minMessages: 2, afk: true },
      generate: async () => NOTE_RAW,
    })
    teardownSecond = await plugin.setup(second.ctx)

    // known_useful by id through the second instance keeps the mapped tag.
    const knownUseful = await second.state.tools.you_should_know_feedback.execute(
      { id, verdict: "known_useful" },
      { sessionID },
    )
    assert.match(knownUseful.content, new RegExp(`Recorded known_useful: ${NOTE_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
    await until(() => storedLines(storage, "known").includes(NOTE_LINE), "the known line via the second instance")
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the known_useful example with the mapped tag via the second instance",
    )

    // known_useful moved the line from `seen` to `known`, so the persisted
    // (seen-only, #135) path no longer resolves the same id through the
    // second instance: it is refused and records nothing, leaving the
    // useful example in place. The line fallback remains available.
    const knownBeforeRepeat = clone(storage.values.get("state")?.known ?? [])
    const repeatKnown = await second.state.tools.you_should_know_mark_known.execute({ id }, { sessionID })
    assert.match(repeatKnown.content, new RegExp(`Unknown note id "${id.replace("-", "\\-")}"`))
    assert.match(repeatKnown.content, /nothing was recorded/)
    assert.deepEqual(storage.values.get("state")?.known ?? [], knownBeforeRepeat)
    assert.equal(
      storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      true,
      "the refused repeat leaves the useful example intact",
    )

    // The exact-session rule still applies to the persisted map.
    const knownBefore = clone(storage.values.get("state")?.known ?? [])
    const wrongSession = await second.state.tools.you_should_know_mark_known.execute(
      { id },
      { sessionID: "ses_afk_id_other_session" },
    )
    assert.match(wrongSession.content, new RegExp(`Unknown note id "${id.replace("-", "\\-")}"`))
    assert.deepEqual(storage.values.get("state")?.known ?? [], knownBefore)

    // The issuing instance still resolves its own id from memory.
    const own = await first.state.tools.you_should_know_feedback.execute({ id, verdict: "useful" }, { sessionID })
    assert.match(own.content, /Recorded useful:/)
  } finally {
    if (teardownSecond) await teardownSecond()
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("an AFK note id resolves through a fresh registry after restart without aliasing the new note", async () => {
  const sessionID = "ses_afk_id_restart"
  const storage = memoryStorage()
  const first = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardownFirst = await plugin.setup(first.ctx)
  let teardownSecond
  try {
    await first.state.hook({ sessionID })
    await until(() => first.state.prompts.length === 1, "the AFK prompt before restart")
    const oldId = first.state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(oldId, "the AFK prompt must carry a note id")
    await until(
      async () => (await first.state.rpc.status({ sessionID })).checking === false,
      "the first check to finish",
    )
    await teardownFirst()

    // A fresh setup is a new registry generation: its first id reuses the
    // sequence number but must never alias the pre-restart note.
    const second = makeContext({
      storage,
      options: { every: 2, minMessages: 2, afk: true },
      generate: async () => NOTE_RAW_2,
    })
    teardownSecond = await plugin.setup(second.ctx)
    // The forced check tool: the loaded session record already counts the
    // first instance's messages, so an idle-hook check would skip on cadence.
    await second.state.tools.you_should_know_check.execute({}, { sessionID })
    await until(() => second.state.prompts.length === 1, "the AFK prompt after restart")
    const newId = second.state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(newId, "the restarted AFK prompt must carry a note id")
    assert.match(newId, /^n1-[a-z0-9]+$/, "the sequence restarts with the new registry")
    assert.notEqual(newId, oldId, "the generation tag differs, so the exact ids differ")
    await until(
      async () => (await second.state.rpc.status({ sessionID })).checking === false,
      "the restarted check to finish",
    )

    // The pre-restart id resolves through the restarted instance to its own
    // original line/tag (known_useful: known plus a useful example).
    const oldResult = await second.state.tools.you_should_know_feedback.execute(
      { id: oldId, verdict: "known_useful" },
      { sessionID },
    )
    assert.match(oldResult.content, /Recorded known_useful: Rotate the signing key/)
    await until(() => storedLines(storage, "known").includes(NOTE_LINE), "the pre-restart line marked known")
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the pre-restart useful example with its tag",
    )
    assert.equal(
      storedLines(storage, "known").includes(NOTE_LINE_2),
      false,
      "the old id must not alias the new note",
    )

    // The new generation's id resolves to the new note with its own tag.
    const newResult = await second.state.tools.you_should_know_feedback.execute(
      { id: newId, verdict: "useful" },
      { sessionID },
    )
    assert.match(newResult.content, /Recorded useful: The mobile bridge/)
    await until(
      () => storedLines(storage, "useful").includes(`You should know: ${NOTE_LINE_2}`),
      "the new note's useful example with its tag",
    )
  } finally {
    if (teardownSecond) await teardownSecond()
    await removeLease(sessionID)
  }
})

test("an AFK note id storage failure does not break the prompt, in-memory resolution or the line fallback", async () => {
  const sessionID = "ses_afk_id_storage_failure"
  const storage = memoryStorage()
  let failAfkWrites = true
  let failAfkReads = false
  const originalGet = storage.get.bind(storage)
  const originalSet = storage.set.bind(storage)
  storage.get = async (key) => {
    if (key === "afk-note-ids" && failAfkReads) throw new Error("afk note id map unavailable")
    return originalGet(key)
  }
  storage.set = async (key, value) => {
    if (key === "afk-note-ids" && failAfkWrites) throw new Error("afk note id map unavailable")
    return originalSet(key, value)
  }
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt despite the storage failure")
    const id = state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(id, "the AFK prompt must still carry its note id")
    assert.equal(storage.values.get("afk-note-ids"), undefined, "the failed write stored nothing")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the check to finish",
    )

    // Even with reads failing too, the issuing instance resolves from memory.
    failAfkReads = true
    const known = await state.tools.you_should_know_mark_known.execute({ id }, { sessionID })
    assert.match(known.content, /Noted as known: Rotate the signing key/)
    await until(() => storedLines(storage, "known").includes(NOTE_LINE), "the known line from memory resolution")

    // And the line fallback records as before.
    const feedback = await state.tools.you_should_know_feedback.execute(
      { line: NOTE_LINE, verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    assert.match(feedback.content, /Recorded useful:/)
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the line-fallback useful example",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a pruned persisted AFK note id is refused while surviving persisted ids still resolve", async () => {
  const sessionID = "ses_afk_id_pruned"
  const seeded = Array.from({ length: 200 }, (_, index) => ({
    id: `n${index + 1}-gseed`,
    sessionID,
    key: afkKey(`Seeded note number ${index + 1}.`),
    tag: "Heads up",
    at: index + 1,
  }))
  // The surviving seeded entry resolves only while its line is in `seen`.
  const storage = memoryStorage({
    "afk-note-ids": { entries: seeded },
    state: { seen: ["Seeded note number 200."] },
  })
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    const id = state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(id, "the AFK prompt must carry a note id")
    await until(
      () => storedAfkNoteIdEntries(storage).some((entry) => entry.id === id),
      "the newly issued id merged into the persisted map",
    )
    const entries = storedAfkNoteIdEntries(storage)
    assert.equal(entries.length, 200, "the persisted map stays at its bound")
    assert.equal(
      entries.some((entry) => entry.id === "n1-gseed"),
      false,
      "issuing one more id prunes the oldest persisted entry",
    )

    const knownBefore = clone(storage.values.get("state")?.known ?? [])
    const refused = await state.tools.you_should_know_mark_known.execute({ id: "n1-gseed" }, { sessionID })
    assert.match(refused.content, /Unknown note id "n1-gseed"/)
    assert.match(refused.content, /nothing was recorded/)
    assert.deepEqual(storage.values.get("state")?.known ?? [], knownBefore)

    const surviving = await state.tools.you_should_know_feedback.execute(
      { id: "n200-gseed", verdict: "useful" },
      { sessionID },
    )
    assert.match(surviving.content, /Recorded useful: Seeded note number 200\./)
    await until(
      () => storedLines(storage, "useful").includes("Heads up: Seeded note number 200."),
      "the surviving persisted entry's useful example with its tag",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the persisted AFK note id map stores only a hash key, no note text", async () => {
  const sessionID = "ses_afk_id_hash_only"
  const storage = memoryStorage()
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    const id = state.prompts[0].text.match(/note id: (n\d+-[a-z0-9]+)/)?.[1]
    assert.ok(id, "the AFK prompt must carry a note id")
    await until(
      () => storedAfkNoteIdEntries(storage).some((entry) => entry.id === id),
      "the persisted AFK note id",
    )
    const serialized = JSON.stringify(storage.values.get("afk-note-ids"))
    assert.equal(serialized.includes(NOTE_LINE), false, "the serialized map contains no note text")
    assert.equal(serialized.includes("Rotate the signing key"), false)
    const entry = storedAfkNoteIdEntries(storage).find((item) => item.id === id)
    assert.deepEqual(Object.keys(entry).sort(), ["at", "id", "key", "sessionID", "tag"])
    assert.equal(entry.key, afkKey(NOTE_LINE), "key is the SHA-256 hex of the normalized line")
    assert.match(entry.key, /^[0-9a-f]{64}$/)
    assert.equal(entry.sessionID, sessionID)
    assert.equal(entry.tag, "Heads up")
    // The line itself is still in the bounded `seen` state the map resolves
    // through (persisted before the prompt, #135).
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a persisted AFK note id whose line left seen is refused and records nothing", async () => {
  const sessionID = "ses_afk_id_seen_pruned"
  const DISTINCTIVE = "Distinctive seen-pruned badger line must stay out of the id map."
  const storage = memoryStorage({
    "afk-note-ids": {
      entries: [
        { id: "n5-gseed", sessionID, key: afkKey(DISTINCTIVE), tag: "Heads up", at: 10 },
      ],
    },
    // The map entry exists, but its line is no longer in `seen`.
    state: { seen: ["An unrelated seen line."] },
  })
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    const knownBefore = clone(storage.values.get("state")?.known ?? [])
    const feedbackBefore = clone(storage.values.get("state")?.feedback ?? [])
    for (const refused of [
      await state.tools.you_should_know_mark_known.execute({ id: "n5-gseed" }, { sessionID }),
      await state.tools.you_should_know_feedback.execute(
        { id: "n5-gseed", verdict: "useful" },
        { sessionID },
      ),
    ]) {
      assert.match(refused.content, /Unknown note id "n5-gseed"/)
      assert.match(refused.content, /nothing was recorded/)
    }
    assert.deepEqual(storage.values.get("state")?.known ?? [], knownBefore)
    assert.deepEqual(storage.values.get("state")?.feedback ?? [], feedbackBefore)

    // The line fallback still records after the seen-pruned refusal.
    const fallback = await state.tools.you_should_know_feedback.execute(
      { line: DISTINCTIVE, verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    assert.match(fallback.content, /Recorded useful:/)
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${DISTINCTIVE}`),
      "the line-fallback useful example",
    )
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a legacy AFK note id map migrates on setup: line dropped, hash kept, valid entries preserved", async () => {
  const sessionID = "ses_afk_id_legacy_migration"
  const LEGACY_LINE = "Legacy otter distinctive migration line."
  const NEW_LINE = "New format badger line."
  const newEntry = {
    id: "n2-gnew",
    sessionID,
    key: afkKey(NEW_LINE),
    tag: "You should know",
    at: 20,
  }
  const storage = memoryStorage({
    "afk-note-ids": {
      entries: [
        { id: "n1-gold", sessionID, line: LEGACY_LINE, tag: "Heads up", at: 10 },
        newEntry,
      ],
    },
    state: { seen: [LEGACY_LINE, NEW_LINE] },
  })
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  // Setup performs the first-read migration (#135) even though no new id
  // is issued here.
  const teardown = await plugin.setup(ctx)
  try {
    const serialized = JSON.stringify(storage.values.get("afk-note-ids"))
    assert.equal(serialized.includes(LEGACY_LINE), false, "the legacy line left shared storage")
    const entries = storedAfkNoteIdEntries(storage)
    assert.equal(entries.length, 2, "migration keeps both entries")
    const legacy = entries.find((entry) => entry.id === "n1-gold")
    assert.deepEqual(legacy, {
      id: "n1-gold",
      sessionID,
      key: afkKey(LEGACY_LINE),
      tag: "Heads up",
      at: 10,
    })
    assert.deepEqual(Object.keys(legacy).sort(), ["at", "id", "key", "sessionID", "tag"])
    assert.deepEqual(
      entries.find((entry) => entry.id === "n2-gnew"),
      newEntry,
      "a valid new-format entry survives migration unchanged",
    )

    // The migrated id resolves through `seen` with its stored tag
    // (known_useful by id), never aliasing the other entry's line.
    const knownUseful = await state.tools.you_should_know_feedback.execute(
      { id: "n1-gold", verdict: "known_useful" },
      { sessionID },
    )
    assert.match(knownUseful.content, /Recorded known_useful: Legacy otter distinctive migration line\./)
    await until(() => storedLines(storage, "known").includes(LEGACY_LINE), "the migrated line marked known")
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${LEGACY_LINE}`),
      "the migrated useful example with its tag",
    )
    assert.equal(storedLines(storage, "known").includes(NEW_LINE), false, "no aliasing to the other line")

    // The preserved new-format entry still resolves through `seen`.
    const known = await state.tools.you_should_know_mark_known.execute({ id: "n2-gnew" }, { sessionID })
    assert.match(known.content, /Noted as known: New format badger line\./)
    await until(() => storedLines(storage, "known").includes(NEW_LINE), "the new-format line marked known")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a migrated legacy AFK note id whose line is not in seen is refused", async () => {
  const sessionID = "ses_afk_id_legacy_seen_pruned"
  const LEGACY_LINE = "Legacy pruned heron line absent from seen."
  const storage = memoryStorage({
    "afk-note-ids": {
      entries: [{ id: "n7-gold", sessionID, line: LEGACY_LINE, tag: "Heads up", at: 10 }],
    },
    state: { seen: ["An unrelated seen line."] },
  })
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    // Migration cleaned the map even though the id cannot resolve.
    assert.equal(
      JSON.stringify(storage.values.get("afk-note-ids")).includes(LEGACY_LINE),
      false,
      "the legacy line left shared storage",
    )
    const knownBefore = clone(storage.values.get("state")?.known ?? [])
    const refused = await state.tools.you_should_know_feedback.execute(
      { id: "n7-gold", verdict: "useful" },
      { sessionID },
    )
    assert.match(refused.content, /Unknown note id "n7-gold"/)
    assert.match(refused.content, /nothing was recorded/)
    assert.deepEqual(storage.values.get("state")?.known ?? [], knownBefore)

    // The line fallback still records.
    const fallback = await state.tools.you_should_know_mark_known.execute(
      { line: LEGACY_LINE },
      { sessionID },
    )
    assert.match(fallback.content, /Noted as known:/)
    await until(() => storedLines(storage, "known").includes(LEGACY_LINE), "the line-fallback known line")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a failed legacy AFK id-map migration rewrite keeps resolution and logs no note text", async () => {
  const sessionID = "ses_afk_id_legacy_write_failure"
  const LEGACY_LINE = "Legacy failing-write distinctive line."
  const storage = memoryStorage({
    "afk-note-ids": {
      entries: [{ id: "n3-gold", sessionID, line: LEGACY_LINE, tag: "Heads up", at: 10 }],
    },
    state: { seen: [LEGACY_LINE] },
  })
  const originalSet = storage.set.bind(storage)
  storage.set = async (key, value) => {
    if (key === "afk-note-ids") throw new Error("afk note id map unavailable")
    return originalSet(key, value)
  }
  const { ctx, state } = makeContext({
    storage,
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const logs = []
  const originalLog = console.log
  console.log = (...args) => logs.push(args.map(String).join(" "))
  let teardown
  try {
    teardown = await plugin.setup(ctx)
    // The sanitized snapshot still resolves the migrated id through `seen`
    // even though the rewrite to storage failed.
    const useful = await state.tools.you_should_know_feedback.execute(
      { id: "n3-gold", verdict: "useful" },
      { sessionID },
    )
    assert.match(useful.content, /Recorded useful: Legacy failing-write distinctive line\./)
    // And the line fallback records as before.
    const fallback = await state.tools.you_should_know_feedback.execute(
      { line: LEGACY_LINE, verdict: "not_useful", tag: "Heads up" },
      { sessionID },
    )
    assert.match(fallback.content, /Recorded not_useful:/)
  } finally {
    console.log = originalLog
    if (teardown) await teardown()
    await removeLease(sessionID)
  }
  const joined = logs.join("\n")
  assert.match(joined, /afk note id migration failed/)
  assert.equal(joined.includes(LEGACY_LINE), false, "migration logs carry no note text")
  assert.equal(joined.includes(sessionID), false, "migration logs carry no session id")
  await until(
    () => storedLines(storage, "useful").includes(`Heads up: ${LEGACY_LINE}`) === false,
    "the fallback verdict replaced the useful example",
  )
})

test("the AFK prompt keeps the away wording without recent presence", async () => {
  const sessionID = "ses_afk_away_wording"
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    const text = state.prompts[0].text
    assert.match(text, /^note id: n1-[a-z0-9]+$/m)
    assert.match(text, /do not wait for me/)
    assert.match(text, /they are away/)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the AFK prompt drops the away wording with recent desktop presence", async () => {
  const sessionID = "ses_afk_present_desktop"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    const text = state.prompts[0].text
    assert.match(text, /^note id: n1-[a-z0-9]+$/m)
    assert.doesNotMatch(text, /do not wait for me/i)
    assert.doesNotMatch(text, /they are away/i)
    assert.match(text, /present/)
    assert.match(text, /destructive or irreversible/)
    assert.match(text, /confirm/)
    assert.equal(desktopRecord(storage, sessionID), undefined, "AFK still prompts instead of storing a desktop note")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the AFK prompt drops the away wording with a recent user message", async () => {
  const sessionID = "ses_afk_present_user"
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    initialMessages: [
      ...assistantMessages(8),
      { type: "user", text: "Please continue.", time: { created: Date.now() } },
    ],
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    const text = state.prompts[0].text
    assert.match(text, /^note id: n1-[a-z0-9]+$/m)
    assert.doesNotMatch(text, /do not wait for me/i)
    assert.doesNotMatch(text, /they are away/i)
    assert.match(text, /present/)
    assert.match(text, /destructive or irreversible/)
    assert.match(text, /confirm/)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a desktop note is stored in plugin storage with no synthetic note or form", async () => {
  const sessionID = "ses_desktop_store"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the stored desktop note")

    const status = await state.rpc.status({ sessionID })
    assert.deepEqual(status.note, {
      line: NOTE_LINE,
      tag: "Heads up",
      explanation: "**Rotate before release**\n- The old key stops working at the cutover.",
    })
    assert.equal(state.syntheticCalls, 0, "a desktop note is not a synthetic inbox item")
    assert.equal(state.prompts.length, 0)
    assert.equal(desktopRecord(storage, sessionID)?.note?.line, NOTE_LINE)
    assert.equal(desktopRecord(storage, sessionID)?.note?.tag, "Heads up")
    assert.equal(
      [...storage.values.keys()].some((key) => key.startsWith("form:")),
      false,
      "no mobile form may be stored",
    )
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a note carries the snapshot basis through desktop storage and the status RPC", async () => {
  const sessionID = "ses_note_basis"
  const newest = Date.UTC(2026, 11, 11, 0, 30, 0)
  const timed = assistantMessages(8).map((message, index) => ({
    ...message,
    time: { created: newest - (7 - index) * 60_000 },
  }))
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: timed,
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the stored desktop note with its basis")

    const status = await state.rpc.status({ sessionID })
    assert.equal(status.note?.basedOnAt, newest)
    assert.equal(desktopRecord(storage, sessionID)?.note?.basedOnAt, newest)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a prompt does not clear a pending desktop note and the next check is blocked", async () => {
  const sessionID = "ses_desktop_prompt"
  let calls = 0
  const { ctx, state, storage, setMessages } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return NOTE_RAW
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the first desktop note")
    assert.equal(calls, 1)

    // A normal prompt adds user and assistant messages. The note is not an
    // inbox item, so nothing delivers or clears it, and the pending note stops
    // the next non-forced check.
    setMessages([
      ...messages,
      { type: "user", text: "Please continue with the release." },
      ...messages.slice(0, 2),
    ])
    await state.hook({ sessionID })
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the blocked check",
    )
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(calls, 1, "a pending desktop note must block the next check")
    assert.equal(state.syntheticCalls, 0)
    assert.equal((await state.rpc.status({ sessionID })).note?.line, NOTE_LINE)
    assert.equal(desktopRecord(storage, sessionID)?.note?.line, NOTE_LINE)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("dismiss clears a desktop note, keeps seen and records no verdict", async () => {
  const sessionID = "ses_desktop_dismiss"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    await state.tools.you_should_know_feedback.execute(
      { line: "An earlier useful note.", verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    await until(() => storedLines(storage, "useful").length === 1, "the earlier useful example")

    assert.deepEqual(await state.rpc.dismiss({ sessionID, line: NOTE_LINE }), { ok: true })
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), false)
    assert.deepEqual(storedLines(storage, "useful"), ["You should know: An earlier useful note."])
    assert.deepEqual(storedLines(storage, "dismissed"), [])
    assert.equal(storedLines(storage, "useful").some((entry) => entry.includes(NOTE_LINE)), false)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("markKnown clears only a matching desktop note and moves the line to known", async () => {
  const sessionID = "ses_desktop_known"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    await state.rpc.markKnown({ sessionID, line: "A different line." })
    assert.equal(
      (await state.rpc.status({ sessionID })).note?.line,
      NOTE_LINE,
      "a non-matching known line must not clear the note",
    )

    assert.deepEqual(await state.rpc.markKnown({ sessionID, line: NOTE_LINE }), { ok: true })
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), true)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), false)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the desktop dismiss known_useful verdict marks known, keeps useful with its tag, and clears the note", async () => {
  const sessionID = "ses_desktop_good_catch"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    // This is the exact RPC the desktop card's Known, good catch button
    // sends. The tag must survive: the server reads the pending note's tag
    // before the composite records useful and marks known.
    assert.deepEqual(
      await state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "known_useful" }),
      { ok: true },
    )
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), true)
    assert.deepEqual(storedLines(storage, "useful"), [`Heads up: ${NOTE_LINE}`])
    assert.equal(storedLines(storage, "dismissed").includes(`Heads up: ${NOTE_LINE}`), false)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the mark-known tool clears a matching desktop note for its session", async () => {
  const sessionID = "ses_desktop_tool_known"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    const tool = state.tools.you_should_know_mark_known
    assert.ok(tool, "the main agent must have the mark-known tool")
    await tool.execute({ line: NOTE_LINE }, { sessionID })

    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), true)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), false)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("Ask keeps the note in the composer, clears it and records no feedback", async () => {
  const sessionID = "ses_desktop_ask"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    // This is the GUI's Ask path: copy the note into the composer first, then
    // dismiss the plugin-owned note with no verdict. Asking is neutral: the
    // person may be asking the agent to verify a suspect note.
    const composer = []
    const current = (await state.rpc.status({ sessionID })).note
    assert.ok(current)
    composer.push({
      label: current.tag,
      title: current.line,
      subject: `${current.tag}: ${current.line}\n\n${current.explanation ?? ""}`.trim(),
    })
    assert.deepEqual(await state.rpc.dismiss({ sessionID, line: current.line }), { ok: true })

    assert.equal(composer[0].title, NOTE_LINE)
    assert.match(composer[0].subject, /old key stops working/)
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
    assert.deepEqual(storedLines(storage, "useful"), [])
    assert.deepEqual(storedLines(storage, "dismissed"), [])
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("Useful records a positive example and clears the desktop note", async () => {
  const sessionID = "ses_desktop_useful"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    assert.deepEqual(
      await state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "useful" }),
      { ok: true },
    )
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.deepEqual(storedLines(storage, "useful"), [`Heads up: ${NOTE_LINE}`])
    assert.deepEqual(storedLines(storage, "dismissed"), [])
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("dismissing a displayed note leaves a newer desktop note pending", async () => {
  const sessionID = "ses_desktop_stale_dismiss"
  let calls = 0
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => {
      calls += 1
      return calls === 1 ? NOTE_RAW : NOTE_RAW_2
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the displayed desktop note")
    const displayed = (await state.rpc.status({ sessionID })).note
    assert.ok(displayed)

    // A forced check replaces the store while the GUI still shows the old
    // cached note. Dismissing the old note must not delete the new one.
    await state.tools.you_should_know_check.execute({}, { sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE_2 && status.checking === false
    }, "the newer desktop note")
    assert.equal(calls, 2)

    assert.deepEqual(await state.rpc.dismiss({ sessionID, line: displayed.line }), { ok: true })
    assert.equal((await state.rpc.status({ sessionID })).note?.line, NOTE_LINE_2)
    assert.equal(desktopRecord(storage, sessionID)?.note?.line, NOTE_LINE_2)
    assert.deepEqual(storedLines(storage, "useful"), [])
    assert.deepEqual(storedLines(storage, "dismissed"), [])

    assert.deepEqual(await state.rpc.dismiss({ sessionID, line: NOTE_LINE_2 }), { ok: true })
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a desktop note is visible from a second instance and blocks its check", async () => {
  const sessionID = "ses_desktop_shared"
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  let calls = 0
  const generate = async () => {
    calls += 1
    return NOTE_RAW
  }
  const first = makeContext({ storage, options, generate })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.rpc.presence({ sessionID })
    await first.state.hook({ sessionID })
    await until(
      async () => (await first.state.rpc.status({ sessionID })).note?.line === NOTE_LINE,
      "the first instance's desktop note",
    )
    await until(
      async () => (await first.state.rpc.status({ sessionID })).checking === false,
      "the first check to finish",
    )

    const second = makeContext({ storage, options, generate })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      assert.equal((await second.state.rpc.status({ sessionID })).note?.line, NOTE_LINE)
      second.setMessages([...messages, ...messages.slice(0, 2)])
      await second.state.hook({ sessionID })
      await until(
        async () => (await second.state.rpc.status({ sessionID })).checking === false,
        "the second instance's blocked check",
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(calls, 1, "the shared pending note must block the second check")
      assert.equal(second.state.syntheticCalls, 0)
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("a desktop note survives a plugin reload", async () => {
  const sessionID = "ses_desktop_reload"
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => NOTE_RAW })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.rpc.presence({ sessionID })
    await first.state.hook({ sessionID })
    await until(
      async () => (await first.state.rpc.status({ sessionID })).note?.line === NOTE_LINE,
      "the first desktop note",
    )
  } finally {
    await teardownFirst()
  }

  const second = makeContext({ storage, options, generate: async () => NOTE_RAW_2 })
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    assert.equal((await second.state.rpc.status({ sessionID })).note?.line, NOTE_LINE)
    assert.equal(desktopRecord(storage, sessionID)?.note?.line, NOTE_LINE)
  } finally {
    await teardownSecond()
    await removeLease(sessionID)
  }
})

test("without desktop presence the synthetic note path is unchanged", async () => {
  const sessionID = "ses_desktop_absent"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.syntheticCalls === 1, "the synthetic note")
    await until(() => storedLines(storage, "seen").includes(NOTE_LINE), "the seen line")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the synthetic check to finish",
    )
    assert.equal(desktopRecord(storage, sessionID), undefined)
    const status = await state.rpc.status({ sessionID })
    assert.equal(status.checking, false)
    assert.equal(status.enabled, true)
    assert.equal(status.eligible, true)
    assert.equal(status.failures, 0)
    assert.equal(typeof status.lastSuccessAt, "number")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("AFK with desktop presence prompts the agent and stores no desktop note", async () => {
  const sessionID = "ses_desktop_afk"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    await until(
      async () => (await state.rpc.status({ sessionID })).checking === false,
      "the AFK check to finish",
    )

    assert.equal(state.syntheticCalls, 0)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("Not useful records a dismissed example and clears the desktop note", async () => {
  const sessionID = "ses_desktop_not_useful"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    assert.deepEqual(
      await state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "not_useful" }),
      { ok: true },
    )
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.deepEqual(storedLines(storage, "dismissed"), [`Heads up: ${NOTE_LINE}`])
    assert.deepEqual(storedLines(storage, "useful"), [])
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("feedback moves between useful and dismissed, dedupes, and known clears both", async () => {
  const sessionID = "ses_feedback_memory"
  const usefulLine = "The cache write costs more than it saves."
  const dismissedLine = "The folder layout is worth a note."
  const knownLine = "Deployments need the maintenance window."
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_feedback
    assert.ok(tool, "the feedback tool must be registered")

    await tool.execute({ line: usefulLine, verdict: "useful", tag: "You should know" }, { sessionID })
    await tool.execute({ line: usefulLine, verdict: "useful", tag: "Heads up" }, { sessionID })
    await until(() => storedLines(storage, "useful").length === 1, "one deduped useful example")
    assert.deepEqual(storedLines(storage, "useful"), [`Heads up: ${usefulLine}`])

    await tool.execute(
      { line: dismissedLine, verdict: "not_useful", tag: "You should know" },
      { sessionID },
    )
    await until(() => storedLines(storage, "dismissed").length === 1, "the dismissed example")

    await tool.execute({ line: usefulLine, verdict: "not_useful", tag: "You should know" }, { sessionID })
    await until(
      () => storedLines(storage, "dismissed").some((entry) => entry.includes(usefulLine)),
      "the moved line",
    )
    assert.deepEqual(storedLines(storage, "useful"), [])
    assert.equal(storedLines(storage, "dismissed").length, 2)

    await tool.execute({ line: usefulLine, verdict: "useful", tag: "You should know" }, { sessionID })
    await until(
      () => storedLines(storage, "useful").some((entry) => entry.includes(usefulLine)),
      "the line moved back",
    )
    assert.equal(storedLines(storage, "dismissed").some((entry) => entry.includes(usefulLine)), false)

    // A known topic wins over both feedback lists.
    await tool.execute({ line: knownLine, verdict: "useful", tag: "You should know" }, { sessionID })
    await tool.execute({ line: knownLine, verdict: "not_useful", tag: "You should know" }, { sessionID })
    await state.tools.you_should_know_mark_known.execute({ line: knownLine }, { sessionID })
    await until(() => storedLines(storage, "known").includes(knownLine), "the known line")
    assert.equal(storedLines(storage, "useful").some((entry) => entry.includes(knownLine)), false)
    assert.equal(storedLines(storage, "dismissed").some((entry) => entry.includes(knownLine)), false)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the feedback tool known_useful records useful first, then marks known preserving it so both coexist", async () => {
  const sessionID = "ses_good_catch_tool"
  const line = "The merge gate was already planned, and the catch still mattered."
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_feedback
    assert.ok(tool, "the feedback tool must be registered")
    assert.deepEqual(tool.input.properties.verdict.enum, ["useful", "not_useful", "known_useful"])

    // An older opposite verdict exists first: the useful-first write inside
    // the composite replaces it, and the mark-known step then preserves the
    // new useful entry (removing older feedback for the line) so both records
    // coexist.
    await tool.execute({ line, verdict: "not_useful", tag: "Heads up" }, { sessionID })
    await until(
      () => storedLines(storage, "dismissed").includes(`Heads up: ${line}`),
      "the older dismissed example",
    )

    const result = await tool.execute({ line, verdict: "known_useful", tag: "Heads up" }, { sessionID })
    assert.match(result.content, /Recorded known_useful/)
    await until(() => storedLines(storage, "known").includes(line), "the known line")
    assert.deepEqual(storedLines(storage, "useful"), [`Heads up: ${line}`])
    assert.equal(storedLines(storage, "dismissed").some((entry) => entry.includes(line)), false)
    const entry = (storage.values.get("state")?.feedback ?? []).find(
      (item) => item.key === noteKey(line),
    )
    assert.equal(entry?.verdict, "useful", "the stored verdict stays useful; no new storage verdict")

    // A later ordinary feedback write merges again and must not erase the
    // coexistence: known suppresses re-offering, useful keeps the signal.
    await tool.execute(
      { line: "An unrelated useful topic.", verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    await until(() => storedLines(storage, "useful").length === 2, "both useful examples")
    assert.equal(storedLines(storage, "known").includes(line), true)
    assert.ok(storedLines(storage, "useful").includes(`Heads up: ${line}`))

    // Plain Knew this afterwards still wins: it removes the useful entry
    // while the topic stays known.
    await state.tools.you_should_know_mark_known.execute({ line }, { sessionID })
    await until(
      () => !storedLines(storage, "useful").some((entry) => entry.includes(line)),
      "the useful entry removed by plain known",
    )
    assert.equal(storedLines(storage, "known").includes(line), true)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a failed useful write in known_useful keeps prior feedback and known unchanged and the note pending", async () => {
  const sessionID = "ses_good_catch_retry"
  const storage = memoryStorage()
  const baseSet = storage.set.bind(storage)
  let failUsefulWrite = false
  storage.set = async (key, value) => {
    // Fail only the useful-first write: a state write carrying the new useful
    // entry for this line before the line is known. A (buggy) fall-through to
    // mark-known would carry known + useful and would succeed here, so the
    // assertions below would catch it.
    if (
      failUsefulWrite &&
      key === "state" &&
      (value?.feedback ?? []).some(
        (entry) => entry.key === noteKey(NOTE_LINE) && entry.verdict === "useful",
      ) &&
      !(value?.known ?? []).some((item) => noteKey(item) === noteKey(NOTE_LINE))
    ) {
      throw new Error("state write failed")
    }
    return baseSet(key, value)
  }
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
    storage,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    // An older opposite verdict exists first. The useful-first write must
    // leave it (and `known`/`seen`) untouched in storage when it fails.
    await state.tools.you_should_know_feedback.execute(
      { line: NOTE_LINE, verdict: "not_useful", tag: "Heads up" },
      { sessionID },
    )
    await until(
      () => storedLines(storage, "dismissed").includes(`Heads up: ${NOTE_LINE}`),
      "the prior dismissed example",
    )
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)

    failUsefulWrite = true
    await assert.rejects(
      () => state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "known_useful" }),
      /Feedback was not recorded/,
    )
    assert.equal(
      (await state.rpc.status({ sessionID })).note?.line,
      NOTE_LINE,
      "the desktop note survives a failed known_useful useful write",
    )
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), false)
    assert.deepEqual(storedLines(storage, "useful"), [])
    assert.deepEqual(storedLines(storage, "dismissed"), [`Heads up: ${NOTE_LINE}`])
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)

    failUsefulWrite = false
    assert.deepEqual(
      await state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "known_useful" }),
      { ok: true },
    )
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.deepEqual(storedLines(storage, "useful"), [`Heads up: ${NOTE_LINE}`])
    assert.deepEqual(storedLines(storage, "dismissed"), [])
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), true)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), false)
    assert.equal(
      (storage.values.get("state")?.feedback ?? []).filter(
        (entry) => entry.key === noteKey(NOTE_LINE),
      ).length,
      1,
      "retry records exactly one useful entry for the line",
    )
  } finally {
    failUsefulWrite = false
    await teardown()
    await removeLease(sessionID)
  }
})

test("a failed known write after the useful entry in known_useful keeps useful, leaves known unset and the note pending", async () => {
  const sessionID = "ses_good_catch_known_retry"
  const storage = memoryStorage()
  const baseSet = storage.set.bind(storage)
  let failKnownWrite = false
  storage.set = async (key, value) => {
    // Fail only the mark-known write: a state write that records this line in
    // `known`. The useful-first write (useful without known) succeeds.
    if (
      failKnownWrite &&
      key === "state" &&
      (value?.known ?? []).some((item) => noteKey(item) === noteKey(NOTE_LINE))
    ) {
      throw new Error("state write failed")
    }
    return baseSet(key, value)
  }
  const options = { every: 2, minMessages: 2 }
  const { ctx, state } = makeContext({
    options,
    generate: async () => NOTE_RAW,
    storage,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    // An older opposite verdict exists first; the successful useful-first
    // write replaces it, so it is gone even though the known write then fails.
    await state.tools.you_should_know_feedback.execute(
      { line: NOTE_LINE, verdict: "not_useful", tag: "Heads up" },
      { sessionID },
    )
    await until(
      () => storedLines(storage, "dismissed").includes(`Heads up: ${NOTE_LINE}`),
      "the prior dismissed example",
    )

    failKnownWrite = true
    await assert.rejects(
      () => state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "known_useful" }),
      /Feedback was not recorded/,
    )
    assert.equal(
      (await state.rpc.status({ sessionID })).note?.line,
      NOTE_LINE,
      "the desktop note stays pending when the known write fails",
    )
    assert.deepEqual(storedLines(storage, "useful"), [`Heads up: ${NOTE_LINE}`])
    assert.deepEqual(storedLines(storage, "dismissed"), [])
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), false)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), true)
    assert.equal(
      (storage.values.get("state")?.feedback ?? []).filter(
        (entry) => entry.key === noteKey(NOTE_LINE),
      ).length,
      1,
    )

    // A second instance merging an unrelated verdict while the known write
    // is still failing must not drop the saved useful entry or set known.
    const second = makeContext({ storage, options, generate: async () => "learn: none" })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      await second.state.tools.you_should_know_feedback.execute(
        { line: "An unrelated recovery topic.", verdict: "useful", tag: "You should know" },
        { sessionID },
      )
      await until(
        () => storedLines(storage, "useful").includes("You should know: An unrelated recovery topic."),
        "the unrelated useful example from the second instance",
      )
      assert.deepEqual(storedLines(storage, "useful"), [
        `Heads up: ${NOTE_LINE}`,
        "You should know: An unrelated recovery topic.",
      ])
      assert.equal(storedLines(storage, "known").includes(NOTE_LINE), false)
    } finally {
      await teardownSecond()
    }

    failKnownWrite = false
    assert.deepEqual(
      await state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "known_useful" }),
      { ok: true },
    )
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal(storedLines(storage, "known").includes(NOTE_LINE), true)
    assert.equal(storedLines(storage, "seen").includes(NOTE_LINE), false)
    assert.deepEqual(storedLines(storage, "dismissed"), [])
    assert.equal(
      (storage.values.get("state")?.feedback ?? []).filter(
        (entry) => entry.key === noteKey(NOTE_LINE),
      ).length,
      1,
      "retry converges to known + exactly one useful entry, with no duplicate",
    )
    assert.ok(storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`))
  } finally {
    failKnownWrite = false
    await teardown()
    await removeLease(sessionID)
  }
})

test("a pending verdict held over a failed write is not restored after another instance marks the topic known", async () => {
  const sessionID = "ses_good_catch_stale_pending"
  const line = "A verdict held pending while the topic becomes known."
  const storage = memoryStorage()
  const baseSet = storage.set.bind(storage)
  let failTargetedWrite = false
  storage.set = async (key, value) => {
    if (
      failTargetedWrite &&
      key === "state" &&
      (value?.feedback ?? []).some((entry) => entry.text.includes(line))
    ) {
      throw new Error("state write failed")
    }
    return baseSet(key, value)
  }
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    const second = makeContext({ storage, options, generate: async () => "learn: none" })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      // Instance B records a verdict before the topic is known anywhere and
      // the write fails, so the entry is held pending for retry.
      failTargetedWrite = true
      const failed = await second.state.tools.you_should_know_feedback.execute(
        { line, verdict: "not_useful", tag: "You should know" },
        { sessionID },
      )
      assert.match(failed.content, /could not be recorded/)

      // Instance A plain-marks the topic known in the meantime.
      await first.state.tools.you_should_know_mark_known.execute({ line }, { sessionID })
      await until(() => storedLines(storage, "known").includes(line), "the known line")

      // B recovers with an unrelated verdict. The held pre-known pending
      // entry must lose to the stored known topic, not be restored by the
      // recovery merge.
      failTargetedWrite = false
      await second.state.tools.you_should_know_feedback.execute(
        { line: "A later recovery topic.", verdict: "useful", tag: "Heads up" },
        { sessionID },
      )
      const entries = storage.values.get("state")?.feedback ?? []
      assert.equal(
        entries.some((entry) => entry.key === noteKey(line)),
        false,
        "the held pre-known verdict is not restored alongside known",
      )
      assert.equal(entries.some((entry) => entry.text.includes("later recovery topic")), true)
      assert.equal(storedLines(storage, "known").includes(line), true)
    } finally {
      await teardownSecond()
    }
  } finally {
    failTargetedWrite = false
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("a long note keeps a stable identity while its prompt text is clipped", async () => {
  const sessionID = "ses_feedback_long"
  const longLine = `The migration ${"leaves the old column in place ".repeat(8)}and that is the risk.`
  assert.ok(longLine.length > 120)
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_feedback
    await tool.execute({ line: longLine, verdict: "useful", tag: "Heads up" }, { sessionID })
    let entries = storage.values.get("state")?.feedback ?? []
    assert.equal(entries.length, 1)
    assert.equal(entries[0].key, noteKey(longLine), "the full line is the stable key")
    assert.ok(entries[0].text.length <= 120)
    assert.ok(entries[0].text.endsWith("\u2026"))

    // A different tag must not duplicate the same long topic.
    await tool.execute({ line: longLine, verdict: "useful", tag: "You should know" }, { sessionID })
    entries = storage.values.get("state")?.feedback ?? []
    assert.equal(entries.length, 1)
    assert.equal(entries[0].verdict, "useful")
    assert.equal(entries[0].key, noteKey(longLine))

    // Moving the verdict replaces the old one even when the display is clipped.
    await tool.execute({ line: longLine, verdict: "not_useful", tag: "You should know" }, { sessionID })
    await until(
      () => (storage.values.get("state")?.feedback ?? [])[0]?.verdict === "not_useful",
      "the moved long note",
    )
    assert.deepEqual(storedLines(storage, "useful"), [])
    assert.equal(storedLines(storage, "dismissed").length, 1)

    // Known removes the long feedback by its stable key.
    await state.tools.you_should_know_mark_known.execute({ line: longLine }, { sessionID })
    await until(() => storedLines(storage, "known").includes(longLine), "the known long line")
    assert.deepEqual(storage.values.get("state")?.feedback, [])
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a stale instance cannot overwrite a newer verdict", async () => {
  const sessionID = "ses_feedback_stale_verdict"
  const line = "A topic whose verdict changes."
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.tools.you_should_know_feedback.execute(
      { line, verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    await until(
      () => (storage.values.get("state")?.feedback ?? [])[0]?.verdict === "useful",
      "the first useful verdict",
    )

    // The second instance loads the useful snapshot.
    const second = makeContext({ storage, options, generate: async () => "learn: none" })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      // The first instance changes the verdict after the second loaded.
      await first.state.tools.you_should_know_feedback.execute(
        { line, verdict: "not_useful", tag: "You should know" },
        { sessionID },
      )
      await until(
        () => (storage.values.get("state")?.feedback ?? [])[0]?.verdict === "not_useful",
        "the newer verdict",
      )

      // A refresh and global write from the stale second instance must not
      // restore its old useful snapshot.
      await second.state.tools.you_should_know_feedback.execute(
        { line: "A different topic from the second instance.", verdict: "useful", tag: "Heads up" },
        { sessionID },
      )
      const entries = storage.values.get("state")?.feedback ?? []
      const changed = entries.find((entry) => entry.key === noteKey(line))
      assert.equal(changed?.verdict, "not_useful")
      assert.equal(storedLines(storage, "useful").includes(`You should know: ${line}`), false)
      assert.equal(storedLines(storage, "dismissed").includes(`You should know: ${line}`), true)
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("concurrent feedback writes from two instances both survive", async () => {
  const storage = memoryStorage()
  const baseGet = storage.get.bind(storage)
  let delayStateRead = 0
  storage.get = async (key) => {
    const value = await baseGet(key)
    if (key === "state" && delayStateRead > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayStateRead))
    }
    return value
  }

  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const second = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    delayStateRead = 60
    await Promise.all([
      first.state.tools.you_should_know_feedback.execute(
        { line: "A useful note from the first writer.", verdict: "useful", tag: "Heads up" },
        { sessionID: SESSION },
      ),
      second.state.tools.you_should_know_feedback.execute(
        { line: "A useful note from the second writer.", verdict: "useful", tag: "Heads up" },
        { sessionID: OTHER },
      ),
    ])
    delayStateRead = 0

    const texts = storedLines(storage, "useful")
    assert.equal(texts.length, 2)
    assert.ok(texts.some((entry) => entry.includes("first writer")))
    assert.ok(texts.some((entry) => entry.includes("second writer")))
    assert.equal((storage.values.get("state")?.feedback ?? []).length, 2)
  } finally {
    delayStateRead = 0
    await teardownSecond()
    await teardownFirst()
    await removeLease("memory:write")
  }
})

test("a failed state read preserves stored feedback and retries pending mutations", async () => {
  const sessionID = "ses_feedback_read_failure"
  const storage = memoryStorage()
  const baseGet = storage.get.bind(storage)
  let failStateRead = false
  storage.get = async (key) => {
    if (failStateRead && key === "state") throw new Error("state read failed")
    return baseGet(key)
  }

  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
    storage,
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_feedback
    await tool.execute(
      { line: "An existing stored verdict.", verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    await until(() => (storage.values.get("state")?.feedback ?? []).length === 1, "the stored verdict")

    failStateRead = true
    const failed = await tool.execute(
      { line: "A verdict held for retry.", verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    assert.match(failed.content, /could not be recorded/)
    assert.equal((storage.values.get("state")?.feedback ?? []).length, 1)

    failStateRead = false
    const retried = await tool.execute(
      { line: "A later verdict after recovery.", verdict: "not_useful", tag: "You should know" },
      { sessionID },
    )
    assert.match(retried.content, /Recorded not_useful/)
    const texts = (storage.values.get("state")?.feedback ?? []).map((entry) => entry.text)
    assert.equal(texts.length, 3)
    assert.ok(texts.some((entry) => entry.includes("existing stored verdict")))
    assert.ok(texts.some((entry) => entry.includes("held for retry")))
    assert.ok(texts.some((entry) => entry.includes("later verdict after recovery")))
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a failed verdict write keeps the desktop note and reports failure", async () => {
  const sessionID = "ses_feedback_write_failure"
  const storage = memoryStorage()
  const baseSet = storage.set.bind(storage)
  let failStateWrite = false
  storage.set = async (key, value) => {
    if (failStateWrite && key === "state") throw new Error("state write failed")
    return baseSet(key, value)
  }
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => NOTE_RAW,
    storage,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    await state.hook({ sessionID })
    await until(async () => {
      const status = await state.rpc.status({ sessionID })
      return status.note?.line === NOTE_LINE && status.checking === false
    }, "the desktop note")

    failStateWrite = true
    await assert.rejects(
      () => state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "useful" }),
      /Feedback was not recorded/,
    )
    assert.equal((await state.rpc.status({ sessionID })).note?.line, NOTE_LINE)
    assert.deepEqual(storage.values.get("state")?.feedback, [])

    const tool = state.tools.you_should_know_feedback
    const failed = await tool.execute(
      { line: "A tool verdict that cannot be saved.", verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    assert.match(failed.content, /could not be recorded/)
    assert.equal((await state.rpc.status({ sessionID })).note?.line, NOTE_LINE)

    failStateWrite = false
    assert.deepEqual(
      await state.rpc.dismiss({ sessionID, line: NOTE_LINE, verdict: "useful" }),
      { ok: true },
    )
    assert.equal((await state.rpc.status({ sessionID })).note, undefined)
    assert.equal((storage.values.get("state")?.feedback ?? []).length, 2)
  } finally {
    failStateWrite = false
    await teardown()
    await removeLease(sessionID)
  }
})

test("an evicted verdict cannot be resurrected by a stale instance", async () => {
  const sessionID = "ses_feedback_evicted"
  const line = "A verdict that will be evicted."
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.tools.you_should_know_feedback.execute(
      { line, verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    await until(
      () => (storage.values.get("state")?.feedback ?? [])[0]?.verdict === "useful",
      "the initial useful verdict",
    )

    // The second instance loads the old useful snapshot.
    const second = makeContext({ storage, options, generate: async () => "learn: none" })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      await first.state.tools.you_should_know_feedback.execute(
        { line, verdict: "not_useful", tag: "You should know" },
        { sessionID },
      )
      for (let index = 0; index < 12; index++) {
        await first.state.tools.you_should_know_feedback.execute(
          { line: `Eviction filler ${index}.`, verdict: "not_useful", tag: "You should know" },
          { sessionID },
        )
      }
      await until(
        () => (storage.values.get("state")?.feedback ?? []).every((entry) => entry.key !== noteKey(line)),
        "the evicted verdict",
      )

      // The stale instance must merge only its new mutation, not its old useful
      // snapshot for the evicted key.
      await second.state.tools.you_should_know_feedback.execute(
        { line: "A later second-instance topic.", verdict: "useful", tag: "Heads up" },
        { sessionID },
      )
      const entries = storage.values.get("state")?.feedback ?? []
      assert.equal(entries.some((entry) => entry.key === noteKey(line)), false)
      assert.equal(entries.some((entry) => entry.text.includes("later second-instance topic")), true)
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("a known-removed verdict cannot be resurrected by a stale instance", async () => {
  const sessionID = "ses_feedback_known_stale"
  const line = "A known topic with a stale useful snapshot."
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.tools.you_should_know_feedback.execute(
      { line, verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    const second = makeContext({ storage, options, generate: async () => "learn: none" })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      await first.state.tools.you_should_know_mark_known.execute({ line }, { sessionID })
      await until(() => storedLines(storage, "known").includes(line), "the known line")
      assert.deepEqual(storage.values.get("state")?.feedback, [])

      await second.state.tools.you_should_know_feedback.execute(
        { line: "A later second-instance note.", verdict: "useful", tag: "Heads up" },
        { sessionID },
      )
      const entries = storage.values.get("state")?.feedback ?? []
      assert.equal(entries.some((entry) => entry.key === noteKey(line)), false)
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("re-recording the oldest feedback on a full list keeps it newest", async () => {
  const sessionID = "ses_feedback_recency"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async () => "learn: none",
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_feedback
    for (let index = 0; index < 12; index++) {
      await tool.execute(
        { line: `Recency topic ${index}.`, verdict: "useful", tag: "You should know" },
        { sessionID },
      )
    }
    await until(() => storedLines(storage, "useful").length === 12, "the full useful list")

    await tool.execute(
      { line: "Recency topic 0.", verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    await tool.execute(
      { line: "Recency topic 12.", verdict: "useful", tag: "You should know" },
      { sessionID },
    )
    const texts = storedLines(storage, "useful")
    assert.equal(texts.length, 12)
    assert.equal(texts.includes("You should know: Recency topic 0."), true, "reinforced entry stays")
    assert.equal(texts.includes("You should know: Recency topic 12."), true, "new entry stays")
    assert.equal(texts.includes("You should know: Recency topic 1."), false, "oldest entry is evicted")
    assert.equal(texts.at(-2), "You should know: Recency topic 0.")
    assert.equal(texts.at(-1), "You should know: Recency topic 12.")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the observer prompt includes bounded useful, dismissed and known sections", async () => {
  const sessionID = "ses_feedback_prompt"
  const prompts = []
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async (input) => {
      prompts.push(input.prompt)
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const tool = state.tools.you_should_know_feedback
    for (let index = 0; index < 15; index++) {
      await tool.execute(
        {
          line: `Useful topic ${index} ${"word ".repeat(40)}`,
          verdict: "useful",
          tag: "Heads up",
        },
        { sessionID },
      )
      await tool.execute(
        {
          line: `Dismissed topic ${index} ${"word ".repeat(40)}`,
          verdict: "not_useful",
          tag: "You should know",
        },
        { sessionID },
      )
    }
    await state.tools.you_should_know_mark_known.execute(
      { line: "Known topic that must not be offered." },
      { sessionID },
    )
    await until(
      () => storedLines(storage, "useful").length === 12 && storedLines(storage, "dismissed").length === 12,
      "the bounded lists",
    )

    await state.tools.you_should_know_check.execute({}, { sessionID })
    await until(() => prompts.length === 1, "the forced check prompt")
    const prompt = prompts[0]
    assert.match(prompt, /Notes this person found useful \(prefer similar\):/)
    assert.match(prompt, /Notes this person dismissed \(avoid similar\):/)
    assert.match(prompt, /Topics the person said they already know \(do not offer\):/)
    assert.match(prompt, /Heads up: Useful topic 14/)
    assert.match(prompt, /You should know: Dismissed topic 14/)
    assert.match(prompt, /Known topic that must not be offered\./)
    assert.equal(prompt.includes("Useful topic 0 "), false, "old examples are pruned")
    assert.equal(prompt.includes("Dismissed topic 0 "), false, "old examples are pruned")

    for (const entry of [...storedLines(storage, "useful"), ...storedLines(storage, "dismissed")]) {
      assert.ok(entry.length <= 120, `entry is ${entry.length} characters`)
    }
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("the side prompt warns about truncated inputs and handled caveats", async () => {
  const sessionID = "ses_prompt_guidance"
  const prompts = []
  const { ctx, state } = makeContext({
    options: { every: 2, minMessages: 2 },
    generate: async (input) => {
      prompts.push(input.prompt)
      return "learn: none"
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.tools.you_should_know_check.execute({}, { sessionID })
    await until(() => prompts.length === 1, "the guidance prompt")
    const prompt = prompts[0]
    assert.match(
      prompt,
      /A truncated tool input may contain exactly the step you think is missing/,
    )
    assert.match(
      prompt,
      /never claim work was skipped, not done, or forgotten from a truncated tool input alone/,
    )
    assert.match(
      prompt,
      /Do not raise a risk, gap, or caveat that the assistant has already explicitly stated, or planned to handle/,
    )
    assert.match(prompt, /shows the plan was dropped, contradicted, or forgotten/)
    assert.match(prompt, /quote the assistant line that shows the plan was dropped/)
    // Person decisions are authoritative (#120/#121): the observer must
    // never claim the person did not decide something they answered.
    assert.match(prompt, /Person decisions:/)
    assert.match(prompt, /\[person answered\]/)
    assert.match(prompt, /authoritative decisions by the person/)
    assert.match(prompt, /Never claim the person did not decide, approve, or answer something/)
    assert.match(prompt, /do not contradict a recorded decision/)
    // Repository revisions (#119/#121): SHAs from different repositories
    // are not one timeline, a pinned dependency is what a consumer build
    // uses, and an A/B is stale only beyond the change under test.
    assert.match(prompt, /Repository revisions and stale evidence:/)
    assert.match(prompt, /verify both SHAs are from the same repository and the same line of history/)
    assert.match(prompt, /pinned dependency revision is what its build uses/)
    assert.match(prompt, /`main` moving does not invalidate the consumer's gate or build/)
    assert.match(prompt, /A\/B comparison is stale only if its two sides differ by more than the change under test/)
    assert.match(prompt, /absolute number measured at another revision is not, by itself, evidence/)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("feedback memory survives a reload and merges across two instances", async () => {
  const sessionID = "ses_feedback_merge"
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    const second = makeContext({ storage, options, generate: async () => "learn: none" })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      await first.state.tools.you_should_know_feedback.execute(
        { line: "A useful note from the first instance.", verdict: "useful", tag: "Heads up" },
        { sessionID: SESSION },
      )
      await second.state.tools.you_should_know_feedback.execute(
        { line: "A dismissed note from the second instance.", verdict: "not_useful", tag: "You should know" },
        { sessionID: OTHER },
      )
      await until(
        () =>
          storedLines(storage, "useful").some((entry) => entry.includes("first instance")) &&
          storedLines(storage, "dismissed").some((entry) => entry.includes("second instance")),
        "both merged feedback lists",
      )

      const prompts = []
      const reloaded = makeContext({
        storage,
        options,
        generate: async (input) => {
          prompts.push(input.prompt)
          return "learn: none"
        },
      })
      const teardownReloaded = await plugin.setup(reloaded.ctx)
      try {
        await reloaded.state.tools.you_should_know_check.execute({}, { sessionID })
        await until(() => prompts.length === 1, "the reloaded prompt")
        assert.match(prompts[0], /Heads up: A useful note from the first instance\./)
        assert.match(prompts[0], /You should know: A dismissed note from the second instance\./)
      } finally {
        await teardownReloaded()
      }
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
    await removeLease(sessionID)
    await removeLease(OTHER)
  }
})

test("reset memory is not resurrected by a stale instance", async () => {
  const sessionID = "ses_feedback_reset_shared"
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options, generate: async () => "learn: none" })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await first.state.tools.you_should_know_feedback.execute(
      { line: "A note that should be forgotten.", verdict: "useful", tag: "Heads up" },
      { sessionID },
    )
    await until(() => storedLines(storage, "useful").length === 1, "the useful example")

    // The second instance loads the example before the reset.
    const prompts = []
    const second = makeContext({
      storage,
      options,
      generate: async (input) => {
        prompts.push(input.prompt)
        return "learn: none"
      },
    })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      const ysk = first.state.commands.get("ysk")
      assert.ok(ysk, "the command must be registered")
      await ysk.execute({
        sessionID,
        prompt: { text: "reset memory" },
        delivery: "queue",
      })

      await second.state.tools.you_should_know_check.execute({}, { sessionID })
      await until(() => prompts.length === 1, "the post-reset prompt")
      assert.equal(
        prompts[0].includes("A note that should be forgotten"),
        false,
        "a stale instance must not merge pre-reset feedback back in",
      )
    } finally {
      await teardownSecond()
    }
  } finally {
    await teardownFirst()
    await removeLease(sessionID)
  }
})

test("AFK delivery tells the agent to record useful or not-useful feedback", async () => {
  const sessionID = "ses_afk_feedback"
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    generate: async () => NOTE_RAW,
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.hook({ sessionID })
    await until(() => state.prompts.length === 1, "the AFK prompt")
    assert.match(state.prompts[0].text, /you_should_know_feedback/)
    assert.match(state.prompts[0].text, /"verdict": "useful"/)
    assert.match(state.prompts[0].text, /"verdict": "not_useful"/)

    const tool = state.tools.you_should_know_feedback
    await tool.execute({ line: NOTE_LINE, verdict: "useful", tag: "Heads up" }, { sessionID })
    await until(
      () => storedLines(storage, "useful").includes(`Heads up: ${NOTE_LINE}`),
      "the AFK useful verdict",
    )
    await tool.execute({ line: NOTE_LINE, verdict: "not_useful", tag: "Heads up" }, { sessionID })
    await until(
      () => storedLines(storage, "dismissed").includes(`Heads up: ${NOTE_LINE}`),
      "the AFK not-useful verdict",
    )
    assert.deepEqual(storedLines(storage, "useful"), [])
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

// Freshness re-check (#73): messages appended while the side call runs are
// re-read after dedupe. A stale note is dropped before every delivery path,
// is not added to `seen`, and is recorded in the bounded stale list.
function staleRaw(line, tag = "Heads up") {
  return [`learn: ${line}`, `tag: ${tag}`, "explain:", "**A title**", "- Detail."].join("\n")
}

function laterText(text) {
  return { type: "assistant", content: [{ type: "text", text }] }
}

test("a stale plain note is dropped before synthetic delivery and kept out of seen", async () => {
  const sessionID = "ses_stale_synthetic"
  const line = "PR #77 has not been merged before the release branch is cut."
  const live = assistantMessages(8)
  let calls = 0
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: live,
    generate: async () => {
      calls += 1
      live.push(laterText("Merged PR #77 into main."))
      return staleRaw(line)
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const result = await state.tools.you_should_know_check.execute({}, { sessionID })
    assert.equal(result.content, "Nothing cleared the bar right now.")
    assert.equal(calls, 1, "the freshness check is a heuristic, not a second model call")
    assert.equal(state.syntheticCalls, 0, "a stale note must not post a synthetic note")
    assert.equal(state.prompts.length, 0)
    assert.equal(desktopRecord(storage, sessionID), undefined)
    assert.equal(storedLines(storage, "seen").includes(line), false, "a stale note must not enter seen")
    const stored = storage.values.get("state")
    assert.equal(stored?.staleDropped, 1)
    assert.equal(stored?.staleDroppedNotes?.length, 1)
    assert.equal(stored?.staleDroppedNotes?.[0]?.line, line)
    assert.equal(stored?.staleDroppedNotes?.[0]?.tag, "Heads up")
    assert.equal(stored?.staleDroppedNotes?.[0]?.reason, "already resolved in later messages")
    assert.equal(typeof stored?.staleDroppedNotes?.[0]?.at, "number")
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a note whose later text says still open still delivers", async () => {
  const sessionID = "ses_stale_fresh"
  const line = "PR #88 has not been merged before the release branch is cut."
  const live = assistantMessages(8)
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: live,
    generate: async () => {
      live.push(laterText("PR #88 is still open."))
      return staleRaw(line)
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const result = await state.tools.you_should_know_check.execute({}, { sessionID })
    assert.match(result.content, /PR #88/)
    assert.equal(state.syntheticCalls, 1, "a still-open note must deliver")
    assert.equal(storedLines(storage, "seen").includes(line), true)
    assert.equal(storage.values.get("state")?.staleDropped ?? 0, 0)
    assert.deepEqual(storage.values.get("state")?.staleDroppedNotes ?? [], [])
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a merged PR does not drop a reworded caveat note with no caveat keywords", async () => {
  const sessionID = "ses_stale_caveat_merge"
  const line = "Secret redaction in lib.js quietly lets unusual secret shapes through."
  const live = assistantMessages(8)
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: live,
    generate: async () => {
      live.push(laterText("PR #88 merged. RESULT PASS, checks green for lib.js."))
      return staleRaw(line)
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const result = await state.tools.you_should_know_check.execute({}, { sessionID })
    assert.match(result.content, /quietly lets unusual secret shapes/)
    assert.equal(state.syntheticCalls, 1, "a merge alone must not suppress a default caveat-safe note")
    assert.equal(storedLines(storage, "seen").includes(line), true)
    assert.equal(storage.values.get("state")?.staleDropped ?? 0, 0)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("an explicit fix still delivers a reworded caveat note through the AFK prompt", async () => {
  // #95: only status notes drop. A caveat delivered to AFK is triaged by the
  // main agent, which can see the later fix for itself.
  const sessionID = "ses_stale_caveat_fix_afk"
  const line = "The secret filter in lib.js quietly lets unusual secret shapes through."
  const live = assistantMessages(8)
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2, afk: true },
    initialMessages: live,
    generate: async () => {
      live.push(laterText("The lib.js redaction gap is fixed."))
      return staleRaw(line)
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    const result = await state.tools.you_should_know_check.execute({}, { sessionID })
    assert.match(result.content, /quietly lets unusual secret shapes/)
    assert.equal(state.prompts.length, 1, "a caveat note must reach the AFK prompt even on a fix signal")
    assert.match(state.prompts[0].text, /quietly lets unusual secret shapes/)
    assert.equal(state.syntheticCalls, 0, "AFK delivery replaces the synthetic note")
    assert.equal(storedLines(storage, "seen").includes(line), true)
    const stored = storage.values.get("state")
    assert.equal(stored?.staleDropped ?? 0, 0, "a caveat drop must never be recorded")
    assert.deepEqual(stored?.staleDroppedNotes ?? [], [])
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("a stale note is dropped before it becomes a desktop note", async () => {
  const sessionID = "ses_stale_desktop"
  const line = "PR #77 has not been merged before the release branch is cut."
  const live = assistantMessages(8)
  const { ctx, state, storage } = makeContext({
    options: { every: 2, minMessages: 2 },
    initialMessages: live,
    generate: async () => {
      live.push(laterText("Merged PR #77 into main."))
      return staleRaw(line)
    },
  })
  const teardown = await plugin.setup(ctx)
  try {
    await state.rpc.presence({ sessionID })
    const result = await state.tools.you_should_know_check.execute({}, { sessionID })
    assert.equal(result.content, "Nothing cleared the bar right now.")
    assert.equal(desktopRecord(storage, sessionID), undefined, "no desktop note may be stored")
    assert.equal(state.syntheticCalls, 0)
    assert.equal(storedLines(storage, "seen").includes(line), false)
    assert.equal(storage.values.get("state")?.staleDropped, 1)
  } finally {
    await teardown()
    await removeLease(sessionID)
  }
})

test("two instances dropping stale notes concurrently preserve both increments", async () => {
  // Both instances refresh a stored count of 0, then drop different notes
  // while both side calls are in flight (the gate releases them together).
  // Merging absolute counters with Math.max would keep 1; pending deltas
  // applied under the write lease must produce 2 with both entries kept.
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const sessionA = "ses_stale_delta_a"
  const sessionB = "ses_stale_delta_b"
  const lineA = "PR #77 has not been merged before the release branch is cut."
  const lineB = "PR #88 has not been merged before the release branch is cut."
  const liveA = assistantMessages(8)
  const liveB = assistantMessages(8)
  let arrived = 0
  const gate = deferred()
  const gated = (live, later, raw) => async () => {
    arrived += 1
    if (arrived === 2) gate.resolve()
    await gate.promise
    live.push(laterText(later))
    return raw
  }
  const first = makeContext({
    storage,
    options,
    initialMessages: liveA,
    generate: gated(liveA, "Merged PR #77 into main.", staleRaw(lineA)),
  })
  const second = makeContext({
    storage,
    options,
    initialMessages: liveB,
    generate: gated(liveB, "Merged PR #88 into main.", staleRaw(lineB)),
  })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const [resultA, resultB] = await Promise.all([
      first.state.tools.you_should_know_check.execute({}, { sessionID: sessionA }),
      second.state.tools.you_should_know_check.execute({}, { sessionID: sessionB }),
    ])
    assert.equal(resultA.content, "Nothing cleared the bar right now.")
    assert.equal(resultB.content, "Nothing cleared the bar right now.")
    assert.equal(first.state.syntheticCalls, 0)
    assert.equal(second.state.syntheticCalls, 0)
    assert.equal(storedLines(storage, "seen").includes(lineA), false)
    assert.equal(storedLines(storage, "seen").includes(lineB), false)

    await until(() => storage.values.get("state")?.staleDropped === 2, "both stale increments")
    const stored = storage.values.get("state")
    assert.equal(stored?.staleDropped, 2, "independent drops from both instances must both count")
    assert.deepEqual(
      (stored?.staleDroppedNotes ?? []).map((entry) => entry.line).sort(),
      [lineA, lineB].sort(),
      "both dropped-note entries are preserved",
    )
    assert.equal(stored?.staleDroppedDelta, undefined, "the pending delta is local-only, never stored")
  } finally {
    await teardownSecond()
    await teardownFirst()
    await removeLease(sessionA)
    await removeLease(sessionB)
  }
})
