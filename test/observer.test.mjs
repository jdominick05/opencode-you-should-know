// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import { test } from "node:test"
import plugin from "../index.ts"

const SESSION = "ses_test"
const OTHER = "ses_other"

const messages = Array.from({ length: 8 }, (_, index) => ({
  type: "assistant",
  content: [{ type: "text", text: `finished step ${index + 1}` }],
}))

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

function makeContext({ hookThrows = false, generate }) {
  const state = { hook: undefined, rpc: undefined, idle: undefined }
  const ctx = {
    options: { mobileForms: false },
    location: { directory: "/work/app" },
    storage: {
      async get() {
        return undefined
      },
      async set() {},
    },
    session: {
      async hook(_name, handler) {
        if (hookThrows) throw new Error("idle hook unavailable")
        state.hook = handler
        return { async dispose() {} }
      },
      async get({ sessionID }) {
        return { data: { id: sessionID, location: { directory: "/work/app" } } }
      },
      async context() {
        return { data: messages }
      },
      async synthetic() {
        return { id: "item-1" }
      },
    },
    model: {
      async default() {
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
          add() {},
        })
        return {}
      },
    },
    rpc: {
      async register(_definition, implementation) {
        state.rpc = implementation
        return {}
      },
    },
  }
  return { ctx, state }
}

async function until(predicate, label, attempts = 200) {
  for (let index = 0; index < attempts; index++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`timed out waiting for ${label}`)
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
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: false })
    assert.deepEqual(await state.rpc.status({ sessionID: OTHER }), { checking: false })

    const hooked = state.hook({ sessionID: SESSION })
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true })
    assert.deepEqual(await state.rpc.status({ sessionID: OTHER }), { checking: false })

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

test("a failed check still clears checking", async () => {
  const { ctx, state } = makeContext({
    generate: () => Promise.reject(new Error("side model failed")),
  })
  const teardown = await plugin.setup(ctx)
  try {
    const hooked = state.hook({ sessionID: SESSION })
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true })
    await hooked
    await until(
      async () => (await state.rpc.status({ sessionID: SESSION })).checking === false,
      "the failed check to clear",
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
    assert.deepEqual(await state.rpc.status({ sessionID: SESSION }), { checking: true })

    // If the subscription awaited the first check, this event could not start
    // a second one while the first side call is still pending.
    state.idle.push({ type: "session.idle", data: { sessionID: OTHER } })
    await until(() => pending.length === 2, "the second side call")
    assert.deepEqual(await state.rpc.status({ sessionID: OTHER }), { checking: true })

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
