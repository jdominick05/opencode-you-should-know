// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// End-to-end desktop-note demo with a fake RPC/GUI: a check stores the note in
// plugin state (no synthetic inbox item, no mobile form), a normal prompt does
// not consume it, and Ask/Dismiss clear it. The composer copy is the delivery.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../index.ts"

const SESSION = "ses_note_demo"
const NOTE_1 = {
  line: "Rotate the signing key before the release.",
  tag: "Heads up",
  explanation: "**Rotate before release**\n- The old key stops working at the cutover.",
}
const NOTE_RAW_1 = [
  `learn: ${NOTE_1.line}`,
  "tag: Heads up",
  "explain:",
  "**Rotate before release**",
  "- The old key stops working at the cutover.",
].join("\n")
const NOTE_2 = {
  line: "The release artifact is written before the test gate passes.",
  tag: "You should know",
  explanation: "**Release order**\n- The artifact is written before the test gate.",
}
const NOTE_RAW_2 = [
  `learn: ${NOTE_2.line}`,
  "tag: You should know",
  "explain:",
  "**Release order**",
  "- The artifact is written before the test gate.",
].join("\n")

const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-note-demo-"))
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
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function assistantMessages(count) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant",
    content: [{ type: "text", text: `finished step ${index + 1}` }],
  }))
}

function storedSeen(storage) {
  return storage.values.get("state")?.seen ?? []
}

function storedForms(storage) {
  return [...storage.values.keys()].filter((key) => key.startsWith("form:"))
}

async function startPlugin() {
  const storage = memoryStorage()
  const messages = assistantMessages(8)
  const state = {
    hook: undefined,
    rpc: undefined,
    prompts: [],
    syntheticCalls: 0,
    generateCount: 0,
    composer: [],
  }

  const ctx = {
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
        state.syntheticCalls += 1
        return { id: `item_${state.syntheticCalls}` }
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
        async text() {
          state.generateCount += 1
          if (state.generateCount === 1) return NOTE_RAW_1
          if (state.generateCount === 2) return NOTE_RAW_2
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
        state.rpc = implementation
        return {}
      },
    },
  }

  const teardown = await plugin.setup(ctx)
  return { storage, messages, state, teardown }
}

// The GUI copy of the server's `dismiss` call plus the local compose action.
function attach(gui, note) {
  gui.composer.push({
    label: note.tag,
    title: note.line,
    subject: `${note.tag}: ${note.line}\n\n${note.explanation ?? ""}`.trim(),
  })
}

let desktop
try {
  process.env.XDG_STATE_HOME = STATE_HOME
  desktop = await startPlugin()
  const { state, storage } = desktop

  await state.rpc.presence({ sessionID: SESSION })
  await state.hook({ sessionID: SESSION })
  await until(async () => {
    const status = await state.rpc.status({ sessionID: SESSION })
    return status.note?.line === NOTE_1.line && status.checking === false
  }, "the plugin-owned desktop note")

  const first = await state.rpc.status({ sessionID: SESSION })
  assert.equal(first.note.tag, NOTE_1.tag)
  assert.match(first.note.explanation, /old key stops working/)
  assert.equal(state.syntheticCalls, 0, "no synthetic inbox item")
  assert.equal(storedForms(storage).length, 0, "no mobile form")
  assert.equal(storedSeen(storage).includes(NOTE_1.line), true, "the line is in seen")

  // A normal prompt arrives while the note is pending. It is not an inbox item,
  // so it cannot be delivered, and the next idle is blocked.
  desktop.messages.push(
    { type: "user", text: "Ignore that for now; continue with the release." },
    ...assistantMessages(2),
  )
  await state.hook({ sessionID: SESSION })
  await until(
    async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
    "the blocked check",
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  const afterPrompt = await state.rpc.status({ sessionID: SESSION })
  assert.equal(state.generateCount, 1, "the pending note must block a new check")
  assert.equal(afterPrompt.note?.line, NOTE_1.line, "the prompt must not consume the note")
  assert.equal(state.syntheticCalls, 0)
  const checksAfterPrompt = state.generateCount

  // Ask: the GUI attaches a copy to the composer, then clears the server note.
  attach(state, afterPrompt.note)
  assert.deepEqual(await state.rpc.dismiss({ sessionID: SESSION, line: NOTE_1.line }), { ok: true })
  assert.equal(state.composer[0].title, NOTE_1.line)
  assert.match(state.composer[0].subject, /old key stops working/)
  assert.equal((await state.rpc.status({ sessionID: SESSION })).note, undefined)
  assert.equal(storedSeen(storage).includes(NOTE_1.line), true)

  // A later check produces a second note; Dismiss clears it and leaves seen.
  desktop.messages.push(...assistantMessages(2))
  await state.hook({ sessionID: SESSION })
  await until(async () => {
    const status = await state.rpc.status({ sessionID: SESSION })
    return status.note?.line === NOTE_2.line && status.checking === false
  }, "the second desktop note")
  assert.equal(storedSeen(storage).includes(NOTE_2.line), true)
  assert.deepEqual(await state.rpc.dismiss({ sessionID: SESSION, line: NOTE_2.line }), { ok: true })
  assert.equal((await state.rpc.status({ sessionID: SESSION })).note, undefined)
  assert.equal(storedSeen(storage).includes(NOTE_2.line), true)

  console.log(`note: ${first.note.tag} \u00b7 ${first.note.line} (plugin-local)`)
  console.log(
    `delivery: synthetic=${state.syntheticCalls}, forms=${storedForms(storage).length}, seen=2`,
  )
  console.log(`prompt: note still pending after a user message; checks=${checksAfterPrompt}`)
  console.log(`ask: composer=${state.composer[0].label}, pending=none, seen kept`)
  console.log(`dismiss: second note cleared, seen kept, pending=none`)
  console.log("RESULT note ok")
} finally {
  if (desktop) await desktop.teardown()
  if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousStateHome
  fs.rmSync(STATE_HOME, { recursive: true, force: true })
}
