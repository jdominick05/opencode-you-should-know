// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../index.ts"
import { acquireCheckLease, releaseCheckLease } from "../lease.js"
import { PLUGIN_NAME, noteWasIgnored } from "../lib.js"
import {
  SETTINGS_KEY,
  SETTINGS_VERSION,
  SETTINGS_WRITE_KEY,
  YSK_COMMANDS,
  applyListChange,
  applyOverrides,
  commandNoticeKind,
  commandText,
  formatChange,
  formatCommandDescription,
  formatCommandSummary,
  formatHelp,
  formatMemoryStatus,
  formatModelRef,
  formatStatus,
  mergeSettings,
  normalizeModelRef,
  parseCommand,
  readSettings,
  subcommandText,
} from "../settings.js"

// Keep the mobile bridge away from a real local OpenCode service.
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-settings-state-"))
const previousStateHome = process.env.XDG_STATE_HOME
process.env.XDG_STATE_HOME = STATE_HOME
test.after(() => {
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
})

const SESSION = "ses_settings"

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function memoryStorage(initial = {}) {
  const values = new Map()
  const writes = new Map()
  for (const [key, value] of Object.entries(initial)) values.set(key, clone(value))
  return {
    values,
    writes,
    async get(key) {
      return values.has(key) ? clone(values.get(key)) : undefined
    },
    async set(key, value) {
      values.set(key, clone(value))
      writes.set(key, (writes.get(key) ?? 0) + 1)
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

function settingsWrites(storage) {
  return storage.writes.get(SETTINGS_KEY) ?? 0
}

function assistantMessages(count) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant",
    content: [{ type: "text", text: `finished step ${index + 1}` }],
  }))
}

function deferred() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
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

async function until(predicate, label, attempts = 300) {
  for (let index = 0; index < attempts; index++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

/**
 * A small stand-in for the host command registry: transforms are layered in
 * registration order and a command name is keyed by name, as OpenCode does.
 * `added` keeps every definition so a test can also simulate a host that does
 * not collapse duplicates.
 */
function hostCommands() {
  let sequence = 0
  const transforms = new Map()
  const added = []
  const definitions = new Map()

  const rebuild = () => {
    definitions.clear()
    for (const id of [...transforms.keys()].sort((a, b) => a - b)) {
      for (const [name, definition] of transforms.get(id)) definitions.set(name, definition)
    }
  }

  return {
    added,
    definitions,
    async transform(callback) {
      const id = ++sequence
      const local = new Map()
      callback({
        add(definition) {
          added.push(definition)
          local.set(definition.name, definition)
        },
      })
      transforms.set(id, local)
      rebuild()
      return {
        async dispose() {
          transforms.delete(id)
          rebuild()
        },
      }
    },
    async list() {
      return {
        location: { directory: "/work/app" },
        data: [...definitions.values()].map(({ name, description }) => ({ name, description })),
      }
    },
  }
}

function makeContext({
  storage = memoryStorage(),
  options = {},
  commands = hostCommands(),
  generate,
  messages = assistantMessages(8),
  synthetic,
  prompt,
  appChannel = "settings-test",
} = {}) {
  const state = {
    hook: undefined,
    rpc: undefined,
    cards: [],
    generateCalls: 0,
    prompts: [],
    tools: {},
  }
  let currentMessages = messages
  let failSettingsGets = 0

  const ctx = {
    app: { name: "OpenCode", version: "test", channel: appChannel },
    options: { mobileForms: false, ...options },
    location: { directory: "/work/app" },
    storage: {
      async get(key) {
        if (key === SETTINGS_KEY && failSettingsGets > 0) {
          failSettingsGets -= 1
          throw new Error("simulated stale read")
        }
        return storage.get(key)
      },
      async set(key, value) {
        await storage.set(key, value)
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
        return { data: currentMessages }
      },
      async synthetic(input) {
        state.cards.push(clone(input))
        if (typeof synthetic === "function") return synthetic(input)
        return { id: `item_${state.cards.length}` }
      },
      async prompt(input) {
        if (typeof prompt === "function") return prompt(input)
        state.prompts.push(clone(input))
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
        text: async () => {
          state.generateCalls += 1
          if (typeof generate === "function") return generate()
          return "learn: none"
        },
      },
    },
    event: {
      subscribe({ signal }) {
        const events = channel()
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
    command: commands,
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
    commands,
    setMessages(next) {
      currentMessages = next
    },
    failNextSettingsRead() {
      failSettingsGets += 1
    },
  }
}

async function runCommand(context, text, sessionID = SESSION) {
  const definition = context.commands.definitions.get("ysk")
  assert.ok(definition, "the ysk command must be registered")
  await definition.execute({
    sessionID,
    prompt: { text },
    delivery: "queue",
  })
  const card = context.state.cards.at(-1)
  assert.ok(card, "the command must post one card")
  return card
}

async function runIdle(context, sessionID = SESSION) {
  await context.state.hook({ sessionID })
  await until(
    async () => (await context.state.rpc.status({ sessionID })).checking === false,
    "the check to finish",
  )
}

async function settle(milliseconds = 80) {
  await new Promise((resolve) => setTimeout(resolve, milliseconds))
}

test("command text accepts both argument-only and full /ysk forms", () => {
  assert.equal(commandText(""), "")
  assert.equal(commandText("/ysk"), "")
  assert.equal(commandText("/ysk status"), "status")
  assert.equal(commandText("  /ysk afk on  "), "afk on")
  assert.equal(commandText("memory"), "memory")
  assert.equal(commandText("/ysksomething"), "/ysksomething")
  assert.deepEqual(parseCommand(commandText("/ysk status")), { kind: "status" })
  assert.deepEqual(parseCommand(commandText("/ysk afk on")), {
    kind: "set",
    key: "afk",
    value: true,
  })
})

test("command parsing handles status, help, sets, lists and resets", () => {
  assert.deepEqual(parseCommand(""), { kind: "status" })
  assert.deepEqual(parseCommand("   "), { kind: "status" })
  assert.deepEqual(parseCommand("status"), { kind: "status" })
  assert.equal(parseCommand("status extra").kind, "error")
  assert.deepEqual(parseCommand("help"), { kind: "help" })
  assert.deepEqual(parseCommand("maxChecks 10"), { kind: "set", key: "maxChecks", value: 10 })
  assert.deepEqual(parseCommand("maxChecks 0"), { kind: "set", key: "maxChecks", value: 0 })
  assert.deepEqual(parseCommand("transcript 30000"), {
    kind: "set",
    key: "maxTranscriptChars",
    value: 30000,
  })
  assert.deepEqual(parseCommand("every 8"), { kind: "set", key: "every", value: 8 })
  assert.deepEqual(parseCommand("minMessages 10"), { kind: "set", key: "minMessages", value: 10 })
  assert.deepEqual(parseCommand("mobileForms off"), {
    kind: "set",
    key: "mobileForms",
    value: false,
  })
  assert.deepEqual(parseCommand("afk on"), { kind: "set", key: "afk", value: true })
  assert.deepEqual(parseCommand("afk off"), { kind: "set", key: "afk", value: false })
  assert.deepEqual(parseCommand("observerModel demo/observer"), {
    kind: "set",
    key: "observerModel",
    value: { providerID: "demo", id: "observer" },
  })
  assert.deepEqual(parseCommand("observerModel demo/observer#fast"), {
    kind: "set",
    key: "observerModel",
    value: { providerID: "demo", id: "observer", variant: "fast" },
  })
  assert.deepEqual(parseCommand("observerModel openrouter/anthropic/claude-sonnet-4"), {
    kind: "set",
    key: "observerModel",
    value: { providerID: "openrouter", id: "anthropic/claude-sonnet-4" },
  })
  assert.deepEqual(parseCommand("observerFallbackModel demo/backup#fast"), {
    kind: "set",
    key: "observerFallbackModel",
    value: { providerID: "demo", id: "backup", variant: "fast" },
  })
  assert.deepEqual(parseCommand("enabled on"), { kind: "set", key: "enabled", value: true })
  assert.deepEqual(parseCommand("projects add /work/app"), {
    kind: "list",
    key: "projects",
    op: "add",
    path: "/work/app",
  })
  assert.deepEqual(parseCommand("exclude set C:\\work\\app"), {
    kind: "list",
    key: "exclude",
    op: "set",
    path: "C:\\work\\app",
  })
  assert.deepEqual(parseCommand("projects add /work/app with space"), {
    kind: "list",
    key: "projects",
    op: "add",
    path: "/work/app with space",
  })
  assert.deepEqual(parseCommand('exclude add "/work/app with space"'), {
    kind: "list",
    key: "exclude",
    op: "add",
    path: "/work/app with space",
  })
  assert.deepEqual(parseCommand("reset"), { kind: "reset", all: true })
  assert.deepEqual(parseCommand("reset all"), { kind: "reset", all: true })
  assert.deepEqual(parseCommand("reset maxChecks"), {
    kind: "reset",
    all: false,
    key: "maxChecks",
  })
  assert.deepEqual(parseCommand("reset transcript"), {
    kind: "reset",
    all: false,
    key: "maxTranscriptChars",
  })
  assert.deepEqual(parseCommand("reset observerModel"), {
    kind: "reset",
    all: false,
    key: "observerModel",
  })
  assert.deepEqual(parseCommand("reset observerFallbackModel"), {
    kind: "reset",
    all: false,
    key: "observerFallbackModel",
  })
  assert.deepEqual(parseCommand("reset afk"), {
    kind: "reset",
    all: false,
    key: "afk",
  })
  assert.deepEqual(parseCommand("memory"), { kind: "memory" })
  assert.deepEqual(parseCommand("reset memory"), { kind: "reset", all: false, memory: true })
  assert.deepEqual(parseCommand("reset all"), { kind: "reset", all: true })
})

test("invalid values are refused with the accepted range and no action", () => {
  const cases = [
    ["maxChecks 201", "0 to 200"],
    ["maxChecks 1.5", "0 to 200"],
    ["maxChecks ten", "0 to 200"],
    ["transcript 7999", "8000 to 200000"],
    ["transcript 200001", "8000 to 200000"],
    ["every 1", "2 to 100"],
    ["minMessages 101", "2 to 100"],
    ["mobileForms maybe", "on or off"],
    ["afk maybe", "on or off"],
    ["enabled 1", "on or off"],
    ["observerModel", "provider/model"],
    ["observerModel demo", "provider/model"],
    ["observerModel /observer", "provider/model"],
    ["observerModel demo/", "provider/model"],
    ["observerModel demo/observer model", "provider/model"],
    ["observerModel demo/observer#", "provider/model"],
    ["observerFallbackModel", "provider/model"],
    ["observerFallbackModel demo", "provider/model"],
    ["observerFallbackModel demo/backup#", "provider/model"],
    ["projects add relative/path", "absolute"],
    ["exclude set ..", "absolute"],
    ["projects add", "absolute"],
    ["projects maybe /work/app", "add, remove or set"],
    ["reset unknown", "Unknown setting"],
    ["memory extra", "memory takes no arguments"],
    ["reset memory extra", "reset memory takes no more arguments"],
    ["maxChecks 10 extra", "maxChecks"],
    ["nonsense", "Unknown setting"],
  ]

  for (const [text, expected] of cases) {
    const action = parseCommand(text)
    assert.equal(action.kind, "error", text)
    assert.match(action.message, new RegExp(expected, "i"), text)
    assert.ok(action.usage)
  }
})

test("status and help never print a path and mark overrides", () => {
  const options = {
    enabled: true,
    mobileForms: true,
    afk: true,
    observerModel: { providerID: "demo", id: "observer", variant: "fast" },
    observerFallbackModel: { providerID: "demo", id: "backup" },
    every: 6,
    minMessages: 8,
    maxChecks: 10,
    maxTranscriptChars: 60_000,
    projects: ["/work/other"],
    exclude: ["/work/private"],
  }
  const overrides = {
    maxChecks: 10,
    mobileForms: true,
    afk: true,
    observerModel: { providerID: "demo", id: "observer", variant: "fast" },
    observerFallbackModel: { providerID: "demo", id: "backup" },
    projects: ["/work/other"],
  }
  const status = formatStatus({ options, overrides, checks: 3 })

  assert.match(status, /enabled: on/)
  assert.match(status, /checks: 3 \/ 10/)
  assert.match(status, /cadence: first at 8, then every 6/)
  const unlimited = formatStatus({
    options: { ...options, maxChecks: 0 },
    overrides: { maxChecks: 0 },
    checks: 3,
  })
  assert.match(unlimited, /^checks: 3$/m)
  assert.doesNotMatch(unlimited, /checks: 3 \//)
  assert.match(status, /transcript: 60000 characters/)
  assert.match(status, /mobile forms: on \(override\)/)
  assert.match(status, /afk: on \(override\)/)
  assert.match(status, /observer model: demo\/observer#fast \(override\)/)
  assert.match(status, /observer fallback model: demo\/backup \(override\)/)
  assert.match(status, /projects allowlist: 1 entry \(override\)/)
  assert.match(status, /exclude: 1 entry/)
  assert.match(
    status,
    /overrides: mobile forms, afk, observer model, observer fallback model, maxChecks, projects allowlist/,
  )
  assert.equal(status.includes("/work/"), false, "status must not print machine paths")

  const same = formatStatus({
    options: { ...options, observerModel: undefined, observerFallbackModel: undefined },
    overrides: {},
    checks: 0,
  })
  assert.match(same, /observer model: same as session/)
  assert.match(same, /observer fallback model: same as primary/)

  const help = formatHelp()
  for (const form of [
    "/ysk enabled on|off",
    "/ysk mobileForms on|off",
    "/ysk afk on|off",
    "/ysk observerModel <provider/model>",
    "/ysk observerFallbackModel <provider/model>",
    "/ysk every <2-100>",
    "/ysk minMessages <2-100>",
    "/ysk maxChecks <0-200> (0 = unlimited)",
    "/ysk transcript <8000-200000>",
    "/ysk projects add|remove|set <absolute path>",
    "/ysk exclude add|remove|set <absolute path>",
    "/ysk memory — show useful, dismissed, known and seen counts, plus stale dropped notes",
    "/ysk reset [key|all]",
    "/ysk reset memory",
  ]) {
    assert.ok(help.includes(form), form)
  }
  assert.match(help, /reset all clears settings overrides only/)
})

test("memory status shows counts only and never a note or path", () => {
  const status = formatMemoryStatus({
    useful: ["Heads up: /work/private/rotating-key note."],
    dismissed: ["You should know: A noisy note."],
    known: ["A known topic.", "/work/private/another."],
    seen: ["A seen note."],
  })
  assert.match(status, /^You should know memory$/m)
  assert.match(status, /^useful: 1$/m)
  assert.match(status, /^dismissed: 1$/m)
  assert.match(status, /^known: 2$/m)
  assert.match(status, /^seen: 1$/m)
  assert.match(status, /^stale dropped: 0$/m)
  assert.equal(status.includes("stale dropped notes:"), false, "no dropped notes section when empty")
  assert.match(status, /Nothing is trained or uploaded/)
  assert.equal(status.includes("/work/private"), false, "status must not print a path")
  assert.equal(status.includes("rotating-key"), false, "status must not print a feedback note")
})

test("memory status shows the stale dropped count and notes, without paths", () => {
  const status = formatMemoryStatus({
    useful: [],
    dismissed: [],
    known: [],
    seen: [],
    staleDropped: 3,
    staleDroppedNotes: [
      {
        line: "PR #77 has not been merged before the release.",
        tag: "Heads up",
        reason: "already resolved in later messages",
        at: 10,
      },
      {
        line: "/work/private/lib.js redaction is best-effort.",
        tag: "You should know",
        reason: "addressed in later messages",
        at: 20,
      },
      {
        line: "docs/how-it-works.md still describes the old flow.",
        tag: "You should know",
        reason: "already resolved in later messages",
        at: 30,
      },
    ],
  })
  assert.match(status, /^stale dropped: 3$/m)
  assert.match(status, /stale dropped notes:/)
  assert.match(status, /- Heads up: PR #77 has not been merged before the release\./)
  assert.match(status, /- You should know: lib\.js redaction is best-effort\./)
  assert.match(status, /- You should know: docs\/how-it-works\.md still describes the old flow\./)
  assert.equal(status.includes("/work/private"), false, "stale notes must not print a machine path")
})

test("the observer model normalizer accepts strings and objects with one rule set", () => {
  assert.deepEqual(normalizeModelRef("demo/observer"), { providerID: "demo", id: "observer" })
  assert.deepEqual(normalizeModelRef(" demo/observer#fast "), {
    providerID: "demo",
    id: "observer",
    variant: "fast",
  })
  assert.deepEqual(normalizeModelRef("openrouter/anthropic/claude-sonnet-4"), {
    providerID: "openrouter",
    id: "anthropic/claude-sonnet-4",
  })
  assert.deepEqual(normalizeModelRef({ providerID: "demo", id: "observer", variant: "fast" }), {
    providerID: "demo",
    id: "observer",
    variant: "fast",
  })
  assert.deepEqual(normalizeModelRef({ providerID: "demo", id: "observer", variant: "" }), {
    providerID: "demo",
    id: "observer",
  })
  assert.equal(normalizeModelRef(""), undefined)
  assert.equal(normalizeModelRef("   "), undefined)
  assert.equal(normalizeModelRef(undefined), undefined)
  assert.equal(normalizeModelRef("demo"), undefined)
  assert.equal(normalizeModelRef("/observer"), undefined)
  assert.equal(normalizeModelRef("demo/"), undefined)
  assert.equal(normalizeModelRef("demo /observer"), undefined)
  assert.deepEqual(normalizeModelRef("demo/observer\n"), { providerID: "demo", id: "observer" })
  assert.equal(normalizeModelRef("demo/observer#"), undefined)
  assert.equal(normalizeModelRef({ providerID: "", id: "observer" }), undefined)
  assert.equal(normalizeModelRef({ providerID: "demo", id: "observer", variant: 1 }), undefined)
  assert.equal(formatModelRef({ providerID: "demo", id: "observer", variant: "fast" }), "demo/observer#fast")
})

test("stored settings are versioned, bounded and merged over the latest write", () => {
  assert.deepEqual(readSettings(undefined), {
    version: SETTINGS_VERSION,
    updatedAt: 0,
    overrides: {},
  })
  assert.deepEqual(
    readSettings({
      version: 99,
      updatedAt: 5,
      overrides: { maxChecks: 4 },
    }).overrides,
    {},
    "an unknown version is ignored",
  )

  const parsed = readSettings({
    version: SETTINGS_VERSION,
    updatedAt: 10,
    overrides: {
      maxChecks: 10,
      every: 0,
      mobileForms: "yes",
      observerModel: { providerID: "demo", id: "observer", variant: "fast" },
      observerFallbackModel: { providerID: "demo", id: "backup" },
      projects: ["relative"],
      exclude: ["/work/private", "/work/private"],
      unknown: true,
    },
  })
  assert.equal(parsed.updatedAt, 10)
  assert.deepEqual(parsed.overrides, {
    maxChecks: 10,
    observerModel: { providerID: "demo", id: "observer", variant: "fast" },
    observerFallbackModel: { providerID: "demo", id: "backup" },
    exclude: ["/work/private"],
  })

  const latest = { version: SETTINGS_VERSION, updatedAt: 50, overrides: { maxChecks: 5 } }
  const merged = mergeSettings(latest, { minMessages: 3, maxChecks: 9 })
  assert.equal(merged.version, SETTINGS_VERSION)
  assert.ok(merged.updatedAt > 50)
  assert.deepEqual(merged.overrides, { maxChecks: 9, minMessages: 3 })

  const reset = mergeSettings(merged, { maxChecks: null })
  assert.deepEqual(reset.overrides, { minMessages: 3 })
  assert.ok(reset.updatedAt > merged.updatedAt)

  const applied = applyOverrides(
    { enabled: true, maxChecks: 20, projects: ["/work/app"] },
    {
      maxChecks: 4,
      projects: ["/work/other"],
      observerModel: "demo/observer",
      observerFallbackModel: "demo/backup",
    },
  )
  assert.equal(applied.maxChecks, 4)
  assert.deepEqual(applied.projects, ["/work/other"])
  assert.deepEqual(applied.observerModel, { providerID: "demo", id: "observer" })
  assert.deepEqual(applied.observerFallbackModel, { providerID: "demo", id: "backup" })

  const badModel = readSettings({
    version: SETTINGS_VERSION,
    updatedAt: 1,
    overrides: { observerModel: "not-a-model", observerFallbackModel: "also-bad" },
  })
  assert.deepEqual(badModel.overrides, {}, "an invalid stored model is ignored")
})

test("list changes add, remove and set without duplicates", () => {
  const current = ["/work/app"]
  assert.deepEqual(applyListChange(current, { op: "add", path: "/work/other" }), {
    list: ["/work/app", "/work/other"],
    changed: true,
  })
  assert.deepEqual(applyListChange(current, { op: "add", path: "/work/app/" }), {
    list: current,
    changed: false,
  })
  assert.deepEqual(applyListChange(current, { op: "remove", path: "/work/app" }), {
    list: [],
    changed: true,
  })
  assert.deepEqual(applyListChange(current, { op: "remove", path: "/work/missing" }), {
    list: current,
    changed: false,
  })
  assert.deepEqual(applyListChange(current, { op: "set", path: "/work/only" }), {
    list: ["/work/only"],
    changed: true,
  })
})

test("a settings card is not treated as an ignored observer note", () => {
  const settings = { type: "synthetic", metadata: { source: PLUGIN_NAME, kind: "settings" } }
  assert.equal(noteWasIgnored([settings]), false)
  assert.equal(
    noteWasIgnored([
      { type: "synthetic", metadata: { source: PLUGIN_NAME, kind: "note" } },
      settings,
    ]),
    true,
    "the note before the settings card is still the last note",
  )
  assert.equal(
    noteWasIgnored([
      { type: "synthetic", metadata: { source: PLUGIN_NAME, kind: "note" } },
      settings,
      { type: "user" },
    ]),
    false,
  )
})

test("legacy useful and dismissed arrays migrate into feedback entries", async () => {
  const storage = memoryStorage({
    state: {
      version: 2,
      enabled: true,
      known: [],
      seen: [],
      useful: ["Heads up: Legacy useful."],
      dismissed: ["You should know: Legacy dismissed."],
    },
  })
  const context = makeContext({ storage, options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    const before = await runCommand(context, "memory")
    assert.match(before.text, /^useful: 1$/m)
    assert.match(before.text, /^dismissed: 1$/m)

    await context.state.tools.you_should_know_feedback.execute(
      { line: "A new useful note.", verdict: "useful", tag: "Heads up" },
      { sessionID: SESSION },
    )
    await until(
      () => (storage.values.get("state")?.feedback ?? []).length === 3,
      "the migrated feedback entries",
    )
    const entries = storage.values.get("state")?.feedback ?? []
    assert.deepEqual(
      entries.map((entry) => entry.text).sort(),
      [
        "Heads up: A new useful note.",
        "Heads up: Legacy useful.",
        "You should know: Legacy dismissed.",
      ],
    )
  } finally {
    await teardown()
  }
})

test("memory command shows counts and reset memory clears feedback and stale drops", async () => {
  const storage = memoryStorage({
    state: {
      version: 2,
      enabled: true,
      known: ["A known topic."],
      seen: ["A previously offered note."],
      useful: [],
      dismissed: [],
      staleDropped: 1,
      staleDroppedNotes: [
        {
          line: "PR #77 has not been merged before the release.",
          tag: "Heads up",
          reason: "already resolved in later messages",
          at: 10,
        },
      ],
    },
  })
  const context = makeContext({ storage, options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    await context.state.tools.you_should_know_feedback.execute(
      { line: "A useful note.", verdict: "useful", tag: "Heads up" },
      { sessionID: SESSION },
    )
    await context.state.tools.you_should_know_feedback.execute(
      { line: "A dismissed note.", verdict: "not_useful", tag: "You should know" },
      { sessionID: SESSION },
    )

    const before = await runCommand(context, "memory")
    assert.match(before.text, /^useful: 1$/m)
    assert.match(before.text, /^dismissed: 1$/m)
    assert.match(before.text, /^known: 1$/m)
    assert.match(before.text, /^seen: 1$/m)
    assert.match(before.text, /^stale dropped: 1$/m)
    assert.match(before.text, /- Heads up: PR #77 has not been merged before the release\./)
    assert.equal(before.text.includes("A useful note"), false, "feedback examples stay counts only")

    const reset = await runCommand(context, "reset memory")
    assert.equal(
      reset.text,
      "Memory cleared: useful and dismissed are empty and stale dropped notes are cleared; known and seen are unchanged.",
    )
    const after = await runCommand(context, "memory")
    assert.match(after.text, /^useful: 0$/m)
    assert.match(after.text, /^dismissed: 0$/m)
    assert.match(after.text, /^known: 1$/m)
    assert.match(after.text, /^seen: 1$/m)
    assert.match(after.text, /^stale dropped: 0$/m)
    assert.equal(after.text.includes("PR #77 has not been merged"), false, "reset clears the stale notes")
    assert.equal(storage.values.get("state")?.known?.length, 1)
    assert.equal(storage.values.get("state")?.seen?.length, 1)
    assert.equal(storage.values.get("state")?.staleDropped, 0)
    assert.deepEqual(storage.values.get("state")?.staleDroppedNotes, [])

    // reset all keeps its settings-only meaning and does not clear memory.
    const all = await runCommand(context, "reset all")
    assert.match(all.text, /All overrides cleared/)
    const final = await runCommand(context, "memory")
    assert.match(final.text, /^known: 1$/m)
    assert.match(final.text, /^seen: 1$/m)
    assert.equal(settingsWrites(storage), 1, "only reset all writes the settings record")

    const reloaded = makeContext({ storage, options: { every: 2, minMessages: 2 } })
    const teardownReloaded = await plugin.setup(reloaded.ctx)
    try {
      const afterReload = await runCommand(reloaded, "memory")
      assert.match(afterReload.text, /^useful: 0$/m)
      assert.match(afterReload.text, /^dismissed: 0$/m)
      assert.match(afterReload.text, /^known: 1$/m)
      assert.match(afterReload.text, /^seen: 1$/m)
      assert.match(afterReload.text, /^stale dropped: 0$/m)
    } finally {
      await teardownReloaded()
    }
  } finally {
    await teardown()
  }
})

test("a failed memory reset reports failure and keeps the feedback", async () => {
  const storage = memoryStorage()
  const originalSet = storage.set.bind(storage)
  let failStateWrite = false
  storage.set = async (key, value) => {
    if (failStateWrite && key === "state") throw new Error("state write failed")
    return originalSet(key, value)
  }
  const context = makeContext({ storage, options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    await context.state.tools.you_should_know_feedback.execute(
      { line: "A useful note that must survive a failed reset.", verdict: "useful", tag: "Heads up" },
      { sessionID: SESSION },
    )
    await until(
      () => (storage.values.get("state")?.feedback ?? []).length === 1,
      "the useful entry",
    )

    failStateWrite = true
    const reset = await runCommand(context, "reset memory")
    assert.equal(reset.text, "Memory could not be cleared; nothing changed.")
    failStateWrite = false

    const after = await runCommand(context, "memory")
    assert.match(after.text, /^useful: 1$/m)
    assert.equal((storage.values.get("state")?.feedback ?? []).length, 1)
  } finally {
    failStateWrite = false
    await teardown()
  }
})

test("a failed memory reset read preserves a known topic from another instance", async () => {
  const storage = memoryStorage()
  const baseGet = storage.get.bind(storage)
  let failStateRead = false
  storage.get = async (key) => {
    if (failStateRead && key === "state") throw new Error("state read failed")
    return baseGet(key)
  }

  const first = makeContext({ storage, options: { every: 2, minMessages: 2 } })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    const knownLine = "A topic known before the failed reset."
    await first.state.tools.you_should_know_mark_known.execute({ line: knownLine }, { sessionID: SESSION })
    await until(
      () => (storage.values.get("state")?.known ?? []).includes(knownLine),
      "the known topic",
    )

    const second = makeContext({ storage, options: { every: 2, minMessages: 2 } })
    const teardownSecond = await plugin.setup(second.ctx)
    try {
      failStateRead = true
      const reset = await runCommand(second, "reset memory")
      assert.equal(reset.text, "Memory could not be cleared; nothing changed.")
      failStateRead = false

      const after = await runCommand(second, "memory")
      assert.match(after.text, /^known: 1$/m)
      assert.equal((storage.values.get("state")?.known ?? []).includes(knownLine), true)
    } finally {
      await teardownSecond()
    }
  } finally {
    failStateRead = false
    await teardownFirst()
  }
})

test("status reports checks used and the command posts a settings card", async () => {
  const context = makeContext({ options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    await runIdle(context)
    await until(() => context.state.generateCalls === 1, "the first check")

    const card = await runCommand(context, "")
    assert.equal(card.description, "You should know: enabled on \u00b7 afk off \u00b7 checks 1")
    assert.equal(card.metadata.source, PLUGIN_NAME)
    assert.equal(card.metadata.kind, "settings")
    assert.equal(card.resume, false)
    assert.match(card.text, /^checks: 1$/m)
    assert.match(card.text, /overrides: none/)

    const afkOn = await runCommand(context, "afk on")
    assert.equal(afkOn.description, "You should know: afk on (override).")
    const statusAfterOn = await context.state.rpc.status({ sessionID: SESSION })
    assert.equal(statusAfterOn.afk, true)
    assert.equal(statusAfterOn.lastCommand?.summary, "afk on (override).")
    assert.equal(statusAfterOn.lastCommand?.body, "afk on (override).")
    assert.equal(statusAfterOn.lastCommand?.kind, "ok")

    const afkOff = await runCommand(context, "afk off")
    assert.equal(afkOff.description, "You should know: afk off (override).")
    const statusAfterOff = await context.state.rpc.status({ sessionID: SESSION })
    assert.equal(statusAfterOff.afk, false)
    assert.equal(statusAfterOff.lastCommand?.summary, "afk off (override).")
    assert.equal(statusAfterOff.lastCommand?.kind, "ok")

    const invalid = await runCommand(context, "afk maybe")
    assert.equal(invalid.description, "You should know: Refused: afk must be on or off.")
    const statusAfterError = await context.state.rpc.status({ sessionID: SESSION })
    assert.equal(statusAfterError.lastCommand?.kind, "error")
    assert.equal(statusAfterError.lastCommand?.summary, "Refused: afk must be on or off.")

    await runCommand(context, "reset all")

    const help = await runCommand(context, "help")
    assert.match(help.text, /\/ysk maxChecks <0-200> \(0 = unlimited\)/)
  } finally {
    await teardown()
  }
})

test("a change applies to the next check without a reload", async () => {
  const context = makeContext({
    options: { every: 2, minMessages: 2, maxChecks: 20 },
  })
  const teardown = await plugin.setup(context.ctx)
  try {
    await runIdle(context)
    await until(() => context.state.generateCalls === 1, "the first check")
    await until(
      () => context.storage.values.get(`session:${encodeURIComponent(SESSION)}`)?.checks === 1,
      "the first check record",
    )

    await runCommand(context, "maxChecks 1")
    const status = await runCommand(context, "")
    assert.match(status.text, /checks: 1 \/ 1/)
    assert.match(status.text, /overrides: maxChecks/)

    context.setMessages(assistantMessages(12))
    await runIdle(context)
    await settle()
    assert.equal(context.state.generateCalls, 1, "lowering maxChecks must stop the next check")
  } finally {
    await teardown()
  }
})

test("the observer model sets, shows, resets and refuses invalid values", async () => {
  const context = makeContext({
    options: { every: 2, minMessages: 2, observerModel: "config/default" },
  })
  const teardown = await plugin.setup(context.ctx)
  try {
    const initial = await runCommand(context, "")
    assert.match(initial.text, /observer model: config\/default/)
    assert.doesNotMatch(initial.text, /observer model: config\/default \(override\)/)

    for (const text of [
      "observerModel",
      "observerModel demo",
      "observerModel /observer",
      "observerModel demo/",
      "observerModel demo/observer model",
      "observerModel demo/observer#",
    ]) {
      const card = await runCommand(context, text)
      assert.match(card.text, /Refused:/, text)
    }
    assert.equal(settingsWrites(context.storage), 0)
    assert.equal(context.storage.values.has(SETTINGS_KEY), false)

    const set = await runCommand(context, "observerModel demo/observer")
    assert.equal(set.text, "observer model set to demo/observer (override).")
    assert.deepEqual(storageOverrides(context.storage).observerModel, {
      providerID: "demo",
      id: "observer",
    })

    const status = await runCommand(context, "")
    assert.match(status.text, /observer model: demo\/observer \(override\)/)
    assert.match(status.text, /overrides: observer model/)

    const reset = await runCommand(context, "reset observerModel")
    assert.equal(reset.text, "observer model reset to config: config/default.")
    const cleared = await runCommand(context, "")
    assert.match(cleared.text, /observer model: config\/default/)
    assert.doesNotMatch(cleared.text, /observer model: config\/default \(override\)/)
    assert.deepEqual(storageOverrides(context.storage), {})
  } finally {
    await teardown()
  }
})

test("the observer fallback model sets, shows and resets", async () => {
  const context = makeContext({
    options: { every: 2, minMessages: 2, observerFallbackModel: "config/backup" },
  })
  const teardown = await plugin.setup(context.ctx)
  try {
    const initial = await runCommand(context, "")
    assert.match(initial.text, /observer fallback model: config\/backup/)
    assert.doesNotMatch(initial.text, /observer fallback model: config\/backup \(override\)/)

    for (const text of [
      "observerFallbackModel",
      "observerFallbackModel demo",
      "observerFallbackModel demo/backup#",
    ]) {
      const card = await runCommand(context, text)
      assert.match(card.text, /Refused:/, text)
    }
    assert.equal(settingsWrites(context.storage), 0)
    assert.equal(context.storage.values.has(SETTINGS_KEY), false)

    const set = await runCommand(context, "observerFallbackModel demo/backup#fast")
    assert.equal(
      set.text,
      "observer fallback model set to demo/backup#fast (override).",
    )
    assert.deepEqual(storageOverrides(context.storage).observerFallbackModel, {
      providerID: "demo",
      id: "backup",
      variant: "fast",
    })

    const status = await runCommand(context, "")
    assert.match(status.text, /observer fallback model: demo\/backup#fast \(override\)/)
    assert.match(status.text, /overrides: observer fallback model/)

    const reset = await runCommand(context, "reset observerFallbackModel")
    assert.equal(
      reset.text,
      "observer fallback model reset to config: config/backup.",
    )
    const cleared = await runCommand(context, "")
    assert.match(cleared.text, /observer fallback model: config\/backup/)
    assert.doesNotMatch(cleared.text, /observer fallback model: config\/backup \(override\)/)
    assert.deepEqual(storageOverrides(context.storage), {})

    // Reset all must clear the fallback override too, not just observerModel.
    await runCommand(context, "observerFallbackModel demo/backup2")
    assert.deepEqual(storageOverrides(context.storage).observerFallbackModel, {
      providerID: "demo",
      id: "backup2",
    })
    const all = await runCommand(context, "reset all")
    assert.equal(all.text, "All overrides cleared; settings come from opencode.json.")
    assert.deepEqual(storageOverrides(context.storage), {})
    const afterAll = await runCommand(context, "")
    assert.match(afterAll.text, /observer fallback model: config\/backup/)
    assert.doesNotMatch(afterAll.text, /observer fallback model: config\/backup \(override\)/)
    assert.doesNotMatch(afterAll.text, /overrides:.*observer fallback model/)
  } finally {
    await teardown()
  }
})

test("an observer model override survives a plugin reload", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, observerModel: "config/default" }
  const first = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    const set = await runCommand(first, "observerModel demo/observer#fast")
    assert.equal(set.text, "observer model set to demo/observer#fast (override).")
  } finally {
    await teardownFirst()
  }

  const second = makeContext({ storage, options })
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const status = await runCommand(second, "")
    assert.match(status.text, /observer model: demo\/observer#fast \(override\)/)
    const reset = await runCommand(second, "reset observerModel")
    assert.equal(reset.text, "observer model reset to config: config/default.")
  } finally {
    await teardownSecond()
  }
})

test("refused values change nothing and write no settings", async () => {
  const context = makeContext({ options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    for (const text of [
      "maxChecks 201",
      "transcript 7999",
      "every 1",
      "minMessages 101",
      "mobileForms maybe",
      "enabled 1",
      "observerModel demo",
      "observerModel /observer",
      "observerModel demo/",
      "projects add relative/path",
      "exclude set ..",
      "reset unknown",
      "nonsense",
    ]) {
      const card = await runCommand(context, text)
      assert.match(card.text, /Refused:/, text)
    }
    assert.equal(settingsWrites(context.storage), 0)
    assert.equal(context.storage.values.has(SETTINGS_KEY), false)
  } finally {
    await teardown()
  }
})

test("settings persist across a plugin reload", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, projects: ["/work/app"] }
  const first = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    await runCommand(first, "transcript 30000")
    await runCommand(first, "mobileForms off")
    await runCommand(first, "projects add /work/other")
    assert.equal(settingsWrites(storage), 3)
  } finally {
    await teardownFirst()
  }

  const second = makeContext({ storage, options })
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const status = await runCommand(second, "")
    assert.match(status.text, /transcript: 30000 characters \(override\)/)
    assert.match(status.text, /mobile forms: off \(override\)/)
    assert.match(status.text, /projects allowlist: 2 entries \(override\)/)
    assert.match(status.text, /overrides: mobile forms, transcript, projects allowlist/)

    await runCommand(second, "reset transcript")
    const reset = await runCommand(second, "")
    assert.match(reset.text, /transcript: 60000 characters/)
    assert.doesNotMatch(reset.text, /transcript: 60000 characters \(override\)/)
  } finally {
    await teardownSecond()
  }
})

test("maxChecks 0 sets unlimited, persists and resets to a positive config cap", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, maxChecks: 20 }
  const first = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    const set = await runCommand(first, "maxChecks 0")
    assert.equal(set.text, "maxChecks set to unlimited (override).")
    const status = await runCommand(first, "")
    assert.match(status.text, /^checks: 0$/m)
    assert.match(status.text, /overrides: maxChecks/)
    assert.equal(storageOverrides(storage).maxChecks, 0)
  } finally {
    await teardownFirst()
  }

  const second = makeContext({ storage, options })
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const status = await runCommand(second, "")
    assert.match(status.text, /^checks: 0$/m)
    assert.match(status.text, /overrides: maxChecks/)

    const reset = await runCommand(second, "reset maxChecks")
    assert.equal(reset.text, "maxChecks reset to config: 20.")
    const capped = await runCommand(second, "")
    assert.match(capped.text, /^checks: 0 \/ 20$/m)
    assert.doesNotMatch(capped.text, /maxChecks/)
  } finally {
    await teardownSecond()
  }
})

test("afk sets, shows, resets and survives a plugin reload", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2 }
  const first = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  try {
    const set = await runCommand(first, "afk on")
    assert.equal(set.text, "afk on (override).")
    const status = await runCommand(first, "")
    assert.match(status.text, /afk: on \(override\)/)
    assert.equal(storageOverrides(storage).afk, true)
  } finally {
    await teardownFirst()
  }

  const second = makeContext({ storage, options })
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    const status = await runCommand(second, "")
    assert.match(status.text, /afk: on \(override\)/)
    const reset = await runCommand(second, "reset afk")
    assert.equal(reset.text, "afk reset to config: off.")
    const cleared = await runCommand(second, "")
    assert.match(cleared.text, /afk: off/)
    assert.doesNotMatch(cleared.text, /afk: off \(override\)/)
    assert.equal(storageOverrides(storage).afk, undefined)
  } finally {
    await teardownSecond()
  }
})

test("two instances see a newer write and a stale instance does not clobber it", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, maxChecks: 20 }
  const first = makeContext({ storage, options })
  const second = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    await runCommand(first, "maxChecks 5")
    await runCommand(first, "observerModel first/observer")
    const firstWrite = clone(storage.values.get(SETTINGS_KEY))

    const seen = await runCommand(second, "")
    assert.match(seen.text, /checks: 0 \/ 5/)
    assert.match(seen.text, /overrides: observer model, maxChecks/)
    assert.match(seen.text, /observer model: first\/observer \(override\)/)

    // Make the second instance's refresh fail so it acts on its stale snapshot.
    // The save path must still re-read and merge instead of replacing the newer
    // maxChecks override.
    second.failNextSettingsRead()
    await runCommand(second, "minMessages 3")

    // A list edit is a function over the latest record, so a stale instance
    // adds to the newer list instead of replacing it with its own snapshot.
    await runCommand(first, "projects add /work/one")
    second.failNextSettingsRead()
    await runCommand(second, "projects add /work/two")

    const final = clone(storage.values.get(SETTINGS_KEY))
    assert.equal(final.overrides.maxChecks, 5)
    assert.equal(final.overrides.minMessages, 3)
    assert.deepEqual(final.overrides.observerModel, { providerID: "first", id: "observer" })
    assert.deepEqual(final.overrides.projects, ["/work/one", "/work/two"])
    assert.ok(final.updatedAt > firstWrite.updatedAt)

    const status = await runCommand(first, "")
    assert.match(
      status.text,
      /overrides: observer model, minMessages, maxChecks, projects allowlist/,
    )
    assert.match(status.text, /checks: 0 \/ 5/)
  } finally {
    await teardownSecond()
    await teardownFirst()
  }
})

test("concurrent settings writes from two instances keep every override", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, maxChecks: 20 }
  const first = makeContext({ storage, options })
  const second = makeContext({ storage, options })
  const third = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  const teardownThird = await plugin.setup(third.ctx)
  try {
    const firstCommand = first.commands.definitions.get("ysk")
    const secondCommand = second.commands.definitions.get("ysk")
    const thirdCommand = third.commands.definitions.get("ysk")
    assert.ok(firstCommand)
    assert.ok(secondCommand)
    assert.ok(thirdCommand)

    await Promise.all([
      firstCommand.execute({
        sessionID: "ses_settings_lock_a",
        prompt: { text: "maxChecks 5" },
        delivery: "queue",
      }),
      secondCommand.execute({
        sessionID: "ses_settings_lock_b",
        prompt: { text: "enabled off" },
        delivery: "queue",
      }),
      thirdCommand.execute({
        sessionID: "ses_settings_lock_c",
        prompt: { text: "observerModel demo/observer" },
        delivery: "queue",
      }),
    ])

    const stored = storage.values.get(SETTINGS_KEY)
    assert.equal(stored.overrides.maxChecks, 5, "the budget override must survive")
    assert.equal(stored.overrides.enabled, false, "the enabled override must survive")
    assert.deepEqual(
      stored.overrides.observerModel,
      { providerID: "demo", id: "observer" },
      "the observer model override must survive",
    )
    assert.equal(settingsWrites(storage), 3)
    assert.match(first.state.cards.at(-1).text, /maxChecks set to 5/)
    assert.match(second.state.cards.at(-1).text, /enabled off/)
    assert.match(third.state.cards.at(-1).text, /observer model set to demo\/observer/)
  } finally {
    await teardownThird()
    await teardownSecond()
    await teardownFirst()
  }
})

test("a held settings lease fails cleanly without a success card or write", async () => {
  const held = await acquireCheckLease(SETTINGS_WRITE_KEY, { ttlMs: 120_000 })
  assert.ok(held, "the test must hold the settings write lease")
  const storage = memoryStorage()
  const context = makeContext({ options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    const card = await runCommand(context, "maxChecks 5")
    assert.match(card.text, /could not be saved/i)
    assert.doesNotMatch(card.text, /maxChecks set to 5/)
    assert.equal(settingsWrites(storage), 0, "no write can be acknowledged")
    assert.equal(storage.values.has(SETTINGS_KEY), false)
  } finally {
    await teardown()
    await releaseCheckLease(held)
  }
})

test("enabled off stops automatic checks but an explicit tool call still runs", async () => {
  const context = makeContext({ options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    await runCommand(context, "enabled off")
    const status = await runCommand(context, "")
    assert.match(status.text, /enabled: off \(override\)/)

    await runIdle(context)
    await settle()
    assert.equal(context.state.generateCalls, 0, "disabled must stop the idle check")

    await context.state.tools.you_should_know_check.execute({}, { sessionID: SESSION })
    await until(() => context.state.generateCalls === 1, "the explicit tool check")

    await runCommand(context, "enabled on")
    context.setMessages(assistantMessages(10))
    await runIdle(context)
    await until(() => context.state.generateCalls === 2, "the check after enabled on")
  } finally {
    await teardown()
  }
})

test("another instance picks up a newer check setting before its next check", async () => {
  const storage = memoryStorage()
  const options = { every: 2, minMessages: 2, maxChecks: 20 }
  const first = makeContext({ storage, options })
  const second = makeContext({ storage, options })
  const teardownFirst = await plugin.setup(first.ctx)
  const teardownSecond = await plugin.setup(second.ctx)
  try {
    await runCommand(first, "minMessages 100")
    await runIdle(second)
    await settle()
    assert.equal(second.state.generateCalls, 0, "the newer minMessages must block the check")

    await runCommand(first, "reset minMessages")
    await runIdle(second)
    await until(() => second.state.generateCalls === 1, "the check after the reset")
  } finally {
    await teardownSecond()
    await teardownFirst()
  }
})

test("reset falls back to config and reset all clears every override", async () => {
  const context = makeContext({
    options: { every: 2, minMessages: 2, maxChecks: 20, projects: ["/work/app"] },
  })
  const teardown = await plugin.setup(context.ctx)
  try {
    await runCommand(context, "maxChecks 7")
    await runCommand(context, "projects add /work/other")
    await runCommand(context, "observerModel demo/observer")
    await runCommand(context, "afk on")
    assert.equal(settingsWrites(context.storage), 4)

    const reset = await runCommand(context, "reset maxChecks")
    assert.match(reset.text, /maxChecks reset to config: 20/)
    const status = await runCommand(context, "")
    assert.match(status.text, /checks: 0 \/ 20/)
    assert.match(status.text, /observer model: demo\/observer \(override\)/)
    assert.match(status.text, /afk: on \(override\)/)
    assert.match(status.text, /overrides: afk, observer model, projects allowlist/)

    const all = await runCommand(context, "reset all")
    assert.match(all.text, /All overrides cleared/)
    const cleared = await runCommand(context, "")
    assert.match(cleared.text, /overrides: none/)
    assert.match(cleared.text, /afk: off/)
    assert.match(cleared.text, /projects allowlist: 1 entry/)
    assert.deepEqual(storageOverrides(context.storage), {})
  } finally {
    await teardown()
  }
})

test("mobileForms off stops a new form and reset restores the mobile path", async () => {
  const forms = []
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname
    if (request.method === "GET" && pathname === "/api/experimental/push") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: { settings: { paused: false }, devices: [{ id: "device-1" }] } }))
      return
    }
    if (request.method === "POST" && /^\/api\/session\/[^/]+\/form$/.test(pathname)) {
      request.resume()
      const id = `form_${forms.length + 1}`
      forms.push(id)
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ id }))
      return
    }
    if (request.method === "GET" && /^\/api\/session\/[^/]+\/form\/[^/]+$/.test(pathname)) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          data: { id: "form_1", title: "You should know", fields: [], state: { status: "pending" } },
        }),
      )
      return
    }
    if (request.method === "GET" && /^\/api\/session\/[^/]+\/inbox$/.test(pathname)) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          data: Array.from({ length: 20 }, (_, index) => ({ id: `item_${index + 1}` })),
        }),
      )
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
  const serviceFile = path.join(STATE_HOME, "opencode", "service-settings-mobile.json")
  await fs.promises.mkdir(path.dirname(serviceFile), { recursive: true })
  await fs.promises.writeFile(
    serviceFile,
    JSON.stringify({ url: `http://127.0.0.1:${address.port}`, password: ["demo", "settings", "pass"].join("-") }),
    "utf8",
  )

  const NOTES = [
    ["learn: The first mobile note is suppressed.", "tag: Heads up"].join("\n"),
    ["learn: The second mobile note reaches the phone.", "tag: You should know"].join("\n"),
  ]
  let generated = 0
  const context = makeContext({
    options: { every: 2, minMessages: 2, mobileForms: true },
    appChannel: "settings-mobile",
    generate: () => {
      generated += 1
      return NOTES[Math.min(generated - 1, NOTES.length - 1)]
    },
  })
  const teardown = await plugin.setup(context.ctx)
  try {
    await runCommand(context, "mobileForms off")
    await runIdle(context, "ses_mobile_off")
    await until(() => context.state.generateCalls === 1, "the off check")
    await settle(120)
    assert.equal(forms.length, 0, "mobileForms off must not create a form")

    await runCommand(context, "reset mobileForms")
    await runIdle(context, "ses_mobile_on")
    await until(() => context.state.generateCalls === 2, "the on check")
    await until(() => forms.length === 1, "the restored mobile form")
  } finally {
    await teardown()
    await fs.promises.rm(serviceFile, { force: true })
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test("a failed AFK prompt falls back to the synthetic note and mobile form", async () => {
  const forms = []
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname
    if (request.method === "GET" && pathname === "/api/experimental/push") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: { settings: { paused: false }, devices: [{ id: "device-afk" }] } }))
      return
    }
    if (request.method === "POST" && /^\/api\/session\/[^/]+\/form$/.test(pathname)) {
      request.resume()
      const id = `form_${forms.length + 1}`
      forms.push(id)
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ id }))
      return
    }
    if (request.method === "GET" && /^\/api\/session\/[^/]+\/form\/[^/]+$/.test(pathname)) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: { id: "form_1", state: { status: "pending" } } }))
      return
    }
    if (request.method === "GET" && /^\/api\/session\/[^/]+\/inbox$/.test(pathname)) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "item_1" }] }))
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
  const serviceFile = path.join(STATE_HOME, "opencode", "service-settings-afk-fallback.json")
  await fs.promises.mkdir(path.dirname(serviceFile), { recursive: true })
  await fs.promises.writeFile(
    serviceFile,
    JSON.stringify({ url: `http://127.0.0.1:${address.port}`, password: ["demo", "afk", "pass"].join("-") }),
    "utf8",
  )

  const context = makeContext({
    options: { every: 2, minMessages: 2, afk: true, mobileForms: true },
    appChannel: "settings-afk-fallback",
    generate: () => "learn: The AFK prompt could not be sent.",
    prompt: async () => {
      throw new Error("prompt unavailable")
    },
  })
  const teardown = await plugin.setup(context.ctx)
  try {
    await runIdle(context, "ses_afk_fallback_form")
    await until(() => forms.length === 1, "the fallback mobile form")
    assert.equal(context.state.prompts.length, 0)
    assert.equal(context.state.cards.length, 1, "the fallback must post one synthetic note")
    assert.match(context.state.cards[0].text, /The AFK prompt could not be sent/)
  } finally {
    await teardown()
    await fs.promises.rm(serviceFile, { force: true })
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test("two different command texts in one session both run", async () => {
  const context = makeContext({ options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    const ysk = context.commands.definitions.get("ysk")
    assert.ok(ysk)
    await Promise.all([
      ysk.execute({ sessionID: SESSION, prompt: { text: "maxChecks 7" }, delivery: "queue" }),
      ysk.execute({ sessionID: SESSION, prompt: { text: "minMessages 3" }, delivery: "queue" }),
    ])

    assert.equal(context.state.cards.length, 2, "both commands must post a card")
    assert.equal(settingsWrites(context.storage), 2, "both commands must write once")
    const stored = context.storage.values.get(SETTINGS_KEY)
    assert.equal(stored.overrides.maxChecks, 7)
    assert.equal(stored.overrides.minMessages, 3)
  } finally {
    await teardown()
  }
})

test("three instances expose one command, post one card and write once", async () => {
  const storage = memoryStorage()
  const commands = hostCommands()
  const options = { every: 2, minMessages: 2, maxChecks: 20 }
  const contexts = [
    makeContext({ storage, commands, options }),
    makeContext({ storage, commands, options }),
    makeContext({ storage, commands, options }),
  ]
  const teardowns = []
  for (const context of contexts) teardowns.push(await plugin.setup(context.ctx))

  async function runShared(text) {
    const before = contexts.map((context) => context.state.cards.length)
    await commands.definitions.get("ysk").execute({
      sessionID: SESSION,
      prompt: { text },
      delivery: "queue",
    })
    const index = contexts.findIndex((context, position) => context.state.cards.length > before[position])
    assert.ok(index >= 0, "the command must post one card")
    return contexts[index].state.cards.at(-1)
  }

  try {
    const expectedNames = YSK_COMMANDS.map((item) => item.name)
    assert.equal(commands.added.length, 3 * expectedNames.length, "each loaded instance registers every command")
    assert.equal(commands.definitions.size, expectedNames.length, "the host keys each command by name")
    assert.deepEqual(
      (await commands.list()).data.map((item) => item.name),
      expectedNames,
    )

    await runShared("maxChecks 7")
    assert.equal(settingsWrites(storage), 1)
    assert.equal(
      contexts.reduce((sum, context) => sum + context.state.cards.length, 0),
      1,
      "one invocation must post exactly one card",
    )

    // Simulate a host that does not collapse duplicate registrations: all three
    // definitions for `ysk` run together. The short command lease must let one through.
    const gate = deferred()
    let syntheticCalls = 0
    for (const context of contexts.slice(0, 2)) {
      context.ctx.session.synthetic = async (input) => {
        syntheticCalls += 1
        context.state.cards.push(clone(input))
        await gate.promise
        return { id: `item_${syntheticCalls}` }
      }
    }
    // The winning definition may be any of the three; gate every context.
    contexts[2].ctx.session.synthetic = async (input) => {
      syntheticCalls += 1
      contexts[2].state.cards.push(clone(input))
      await gate.promise
      return { id: `item_${syntheticCalls}` }
    }

    let settled = 0
    const yskDefinitions = commands.added.filter((definition) => definition.name === "ysk")
    const runs = yskDefinitions.map((definition) =>
      definition
        .execute({ sessionID: SESSION, prompt: { text: "every 7" }, delivery: "queue" })
        .then(() => {
          settled += 1
        }),
    )
    await until(() => settled >= 2, "the two losing handlers")
    await until(() => syntheticCalls === 1, "the winning handler's card")
    assert.equal(syntheticCalls, 1, "only one duplicate handler may post a card")
    const writesBefore = settingsWrites(storage)
    gate.resolve()
    await Promise.all(runs)

    assert.equal(syntheticCalls, 1)
    assert.equal(settingsWrites(storage), writesBefore, "only the winner writes settings")
    assert.equal(storage.values.get(SETTINGS_KEY).overrides.every, 7)

    // The commands survive the instance whose registration is current leaving.
    await teardowns[2]()
    assert.equal(commands.definitions.size, expectedNames.length, "another registration must own every command")
    const after = await runShared("")
    assert.match(after.text, /checks: 0 \/ 7/)

    // Keep the remaining teardown order safe.
    teardowns[2] = async () => {}
  } finally {
    for (const teardown of teardowns.reverse()) await teardown()
  }
})

function storageOverrides(storage) {
  return storage.values.get(SETTINGS_KEY)?.overrides ?? {}
}

test("command summaries and descriptions report the actual change without leaking paths", () => {
  const afkOn = parseCommand("afk on")
  const afkOnBody = formatChange(afkOn, { options: { afk: true }, overrides: { afk: true } })
  assert.equal(formatCommandSummary(afkOn, afkOnBody), "afk on (override).")
  assert.equal(formatCommandDescription(afkOn, afkOnBody), "You should know: afk on (override).")
  assert.equal(commandNoticeKind(afkOn), "ok")

  const statusAction = parseCommand("status")
  assert.equal(
    formatCommandDescription(statusAction, "You should know settings", {
      options: { enabled: true, afk: true, maxChecks: 0 },
      checks: 3,
    }),
    "You should know: enabled on \u00b7 afk on \u00b7 checks 3",
  )
  assert.equal(commandNoticeKind(statusAction), "info")

  const memoryAction = parseCommand("memory")
  assert.equal(
    formatCommandSummary(memoryAction, "You should know memory", {
      memory: { useful: ["a"], dismissed: ["b", "c"], known: ["d"], staleDropped: 2 },
    }),
    "memory: 1 useful, 2 dismissed, 1 known, 2 stale dropped",
  )
  assert.equal(commandNoticeKind(memoryAction), "info")

  const bad = parseCommand("afk maybe")
  const badBody = formatChange(bad, { options: {}, overrides: {} })
  assert.equal(
    formatCommandDescription(bad, badBody),
    "You should know: Refused: afk must be on or off.",
  )
  assert.equal(commandNoticeKind(bad), "error")
  assert.equal(commandNoticeKind(afkOn, true), "error")

  const addPath = parseCommand("projects add /secret/work/repo")
  const addBody = formatChange(addPath, {
    options: { projects: ["/secret/work/repo"] },
    overrides: { projects: ["/secret/work/repo"] },
  })
  assert.doesNotMatch(formatCommandDescription(addPath, addBody), /secret/)
})

test("/ysk skips synthetic inbox when Desktop/TUI presence is active and falls back on notice write failure", async () => {
  const storage = memoryStorage()
  let failNoticeWrite = false
  const baseSet = storage.set.bind(storage)
  storage.set = async (key, value) => {
    if (failNoticeWrite && key.startsWith("command-notice:")) {
      throw new Error("notice write failed")
    }
    return baseSet(key, value)
  }

  const context = makeContext({ storage, options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    await context.state.rpc.presence({ sessionID: SESSION })
    const cardsBefore = context.state.cards.length

    await context.commands.definitions.get("ysk").execute({
      sessionID: SESSION,
      prompt: { text: "afk on" },
      delivery: "queue",
    })
    assert.equal(
      context.state.cards.length,
      cardsBefore,
      "desktop/TUI presence must keep /ysk output out of synthetic session context",
    )
    const status = await context.state.rpc.status({ sessionID: SESSION })
    assert.equal(status.afk, true)
    assert.equal(status.lastCommand?.summary, "afk on (override).")
    assert.equal(status.lastCommand?.kind, "ok")

    // If storing the command notice fails, fall back to the synthetic card so output is not lost.
    failNoticeWrite = true
    await context.commands.definitions.get("ysk").execute({
      sessionID: SESSION,
      prompt: { text: "afk off" },
      delivery: "queue",
    })
    failNoticeWrite = false
    assert.equal(context.state.cards.length, cardsBefore + 1)
    assert.equal(context.state.cards.at(-1).description, "You should know: afk off (override).")
  } finally {
    failNoticeWrite = false
    await teardown()
  }
})

test("namespaced /ysk:* slash commands register for every setting and route through the shared parser", async () => {
  assert.equal(YSK_COMMANDS.length, 17)
  assert.equal(new Set(YSK_COMMANDS.map((item) => item.name)).size, 17)
  assert.equal(subcommandText("ysk:afk", "afk", "on"), "afk on")
  assert.equal(subcommandText("ysk:afk", "afk", "/ysk:afk off"), "afk off")
  assert.equal(subcommandText("ysk:status", "status", ""), "status")
  assert.equal(subcommandText("ysk:status", "status", "/ysk:status"), "status")
  assert.equal(subcommandText("ysk:reset-memory", "reset memory", ""), "reset memory")
  assert.equal(subcommandText("ysk:reset-memory", "reset memory", "/ysk:reset-memory"), "reset memory")
  assert.equal(subcommandText("ysk:projects", "projects", "add /work/app"), "projects add /work/app")
  assert.equal(subcommandText("ysk", "", "/ysk afk on"), "afk on")

  const context = makeContext({ options: { every: 2, minMessages: 2 } })
  const teardown = await plugin.setup(context.ctx)
  try {
    const runNamed = async (name, text = "") => {
      const def = context.commands.definitions.get(name)
      assert.ok(def, `missing command ${name}`)
      await def.execute({ sessionID: SESSION, prompt: { text }, delivery: "queue" })
      return context.state.cards.at(-1)
    }

    const afkOn = await runNamed("ysk:afk", "on")
    assert.equal(afkOn.text, "afk on (override).")
    assert.equal((await context.state.rpc.status({ sessionID: SESSION })).afk, true)

    const status = await runNamed("ysk:status", "/ysk:status")
    assert.match(status.text, /afk: on \(override\)/)

    const maxChecks = await runNamed("ysk:maxChecks", "12")
    assert.equal(maxChecks.text, "maxChecks set to 12 (override).")

    const badAfk = await runNamed("ysk:afk", "")
    assert.match(badAfk.text, /Refused: Usage: \/ysk afk on\|off/)

    const memReset = await runNamed("ysk:reset-memory", "")
    assert.match(memReset.text, /Memory cleared/)

    const resetAll = await runNamed("ysk:reset", "all")
    assert.match(resetAll.text, /All overrides cleared/)
    assert.equal((await context.state.rpc.status({ sessionID: SESSION })).afk, false)
  } finally {
    await teardown()
  }
})
