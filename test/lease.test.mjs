// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import {
  COMMAND_LEASE_TTL_MS,
  LEASE_PRUNE_GRACE_MS,
  LEASE_TTL_MS,
  MAX_SIDE_CALL_TIMEOUT_MS,
  SIDE_CALL_TIMEOUT_MS,
  SideCallTimeout,
  acquireCheckLease,
  acquireCommandLease,
  callWithTimeout,
  commandLeaseKey,
  leaseDirectory,
  leaseRoot,
  releaseCheckLease,
  releaseCommandLease,
} from "../lease.js"

function leaseFiles(directory) {
  try {
    return fs.readdirSync(directory).filter((name) => name.endsWith(".lease"))
  } catch {
    return []
  }
}

async function makeRoot() {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), "ysk-lease-"))
}

test("the lease outlives one full side-call attempt", () => {
  assert.equal(MAX_SIDE_CALL_TIMEOUT_MS, 119_000)
  assert.ok(LEASE_TTL_MS > MAX_SIDE_CALL_TIMEOUT_MS)
  assert.ok(LEASE_TTL_MS > SIDE_CALL_TIMEOUT_MS)
  assert.ok(LEASE_TTL_MS - MAX_SIDE_CALL_TIMEOUT_MS >= 1_000)
})

test("100 parallel contenders elect exactly one winner", async () => {
  const root = await makeRoot()
  try {
    const sessionID = "ses_lease_parallel"
    const leases = await Promise.all(
      Array.from({ length: 100 }, () => acquireCheckLease(sessionID, { root })),
    )
    const winners = leases.filter(Boolean)
    assert.equal(winners.length, 1, `expected one winner, got ${winners.length}`)
    assert.equal(leases.length - winners.length, 99)

    await releaseCheckLease(winners[0])
    assert.deepEqual(leaseFiles(leaseDirectory(sessionID, { root })), [])
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("expired contenders are ignored, not reclaimed by deletion", async () => {
  const root = await makeRoot()
  try {
    const sessionID = "ses_lease_expired"
    const directory = leaseDirectory(sessionID, { root })
    await fs.promises.mkdir(directory, { recursive: true })

    const stale = path.join(directory, "stale.lease")
    await fs.promises.writeFile(
      stale,
      JSON.stringify({
        owner: "stale",
        createdAt: "1",
        expiresAt: Date.now() - LEASE_PRUNE_GRACE_MS - 1_000,
      }),
      "utf8",
    )
    const recent = path.join(directory, "recent.lease")
    await fs.promises.writeFile(
      recent,
      JSON.stringify({ owner: "recent", createdAt: "2", expiresAt: Date.now() - 10 }),
      "utf8",
    )

    const leases = await Promise.all(
      Array.from({ length: 50 }, () => acquireCheckLease(sessionID, { root })),
    )
    const winners = leases.filter(Boolean)
    assert.equal(winners.length, 1)
    await releaseCheckLease(winners[0])

    assert.equal(fs.existsSync(stale), false, "an old expired contender is pruned")
    assert.equal(fs.existsSync(recent), true, "a recently expired contender keeps the grace period")

    const next = await acquireCheckLease(sessionID, { root })
    assert.ok(next, "expired files must not block a new check")
    await releaseCheckLease(next)
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("release deletes only the owner's contender file", async () => {
  const root = await makeRoot()
  try {
    const sessionID = "ses_lease_release"
    const first = await acquireCheckLease(sessionID, { root })
    assert.ok(first)
    const second = await acquireCheckLease(sessionID, { root })
    assert.equal(second, null, "a live lease must block a second contender")

    assert.equal(await releaseCheckLease(first), true)
    assert.equal(fs.existsSync(first.path), false)
    assert.deepEqual(leaseFiles(leaseDirectory(sessionID, { root })), [])
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("a delayed writer cannot displace an acquired lease", async () => {
  const root = await makeRoot()
  const sessionID = "ses_lease_delayed"
  const original = fs.promises.writeFile
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let reached
  const atGate = new Promise((resolve) => {
    reached = resolve
  })

  try {
    fs.promises.writeFile = async (file, data, options) => {
      if (String(file).endsWith("paused.lease")) {
        reached()
        await gate
        const value = JSON.parse(String(data))
        value.createdAt = "1"
        data = JSON.stringify(value)
      }
      return original.call(fs.promises, file, data, options)
    }

    const paused = acquireCheckLease(sessionID, { root, owner: "paused" })
    await atGate
    const held = await acquireCheckLease(sessionID, { root, owner: "holder" })
    assert.ok(held, "the first completed contender must win")

    release()
    const late = await paused
    assert.equal(late, null, "the delayed writer must lose despite its older createdAt")
    assert.deepEqual(leaseFiles(leaseDirectory(sessionID, { root })), ["holder.lease"])
    await releaseCheckLease(held)
  } finally {
    fs.promises.writeFile = original
    release()
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("a contender that wrote first wins even when it reads second", async () => {
  const root = await makeRoot()
  const sessionID = "ses_lease_write_first"
  const original = fs.promises.readdir
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let firstRead
  const reading = new Promise((resolve) => {
    firstRead = resolve
  })
  let calls = 0

  try {
    fs.promises.readdir = async (...args) => {
      calls += 1
      if (calls === 1) {
        firstRead()
        await gate
      }
      return original.apply(fs.promises, args)
    }

    const first = acquireCheckLease(sessionID, { root, owner: "first" })
    await reading
    const second = await acquireCheckLease(sessionID, { root, owner: "second" })
    assert.equal(second, null, "the later writer must lose")

    release()
    const winner = await first
    assert.ok(winner, "the earlier writer must win")
    assert.equal(winner.owner, "first")
    assert.deepEqual(leaseFiles(leaseDirectory(sessionID, { root })), ["first.lease"])
    await releaseCheckLease(winner)
  } finally {
    fs.promises.readdir = original
    release()
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("the command lease admits one concurrent handler and releases by owner", async () => {
  const root = await makeRoot()
  try {
    const sessionID = "ses_lease_command"
    const text = "maxChecks 7"
    const leases = await Promise.all(
      Array.from({ length: 20 }, () => acquireCommandLease(sessionID, text, { root })),
    )
    const winners = leases.filter(Boolean)
    assert.equal(winners.length, 1, `expected one winner, got ${winners.length}`)
    assert.ok(winners[0].expiresAt > Date.now())
    assert.ok(winners[0].expiresAt - Date.now() <= COMMAND_LEASE_TTL_MS)

    assert.equal(await releaseCommandLease(winners[0]), true)
    assert.equal(await releaseCommandLease(winners[0]), false, "a second release is a no-op")

    const next = await acquireCommandLease(sessionID, text, { root })
    assert.ok(next, "the command lease is reusable after release")
    await releaseCommandLease(next)
    assert.deepEqual(leaseFiles(leaseDirectory(commandLeaseKey(sessionID, text), { root })), [])
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("different command texts in one session acquire independently", async () => {
  const root = await makeRoot()
  try {
    const sessionID = "ses_lease_command_texts"
    const [status, change] = await Promise.all([
      acquireCommandLease(sessionID, "", { root }),
      acquireCommandLease(sessionID, "maxChecks 7", { root }),
    ])
    try {
      assert.ok(status, "the status command must acquire its own lease")
      assert.ok(change, "a different command text must not be blocked")
      assert.notEqual(status.path, change.path)
    } finally {
      await releaseCommandLease(status)
      await releaseCommandLease(change)
    }
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("an expired command lease is ignored and not unlinked by a contender", async () => {
  const root = await makeRoot()
  try {
    const sessionID = "ses_lease_command_expired"
    const text = "reset all"
    const directory = leaseDirectory(commandLeaseKey(sessionID, text), { root })
    await fs.promises.mkdir(directory, { recursive: true })
    const stale = path.join(directory, "stale.lease")
    await fs.promises.writeFile(
      stale,
      JSON.stringify({ owner: "stale", createdAt: "1", expiresAt: Date.now() - 1_000 }),
      "utf8",
    )

    const lease = await acquireCommandLease(sessionID, text, { root })
    try {
      assert.ok(lease, "an expired command lease must not block forever")
      assert.notEqual(lease.owner, "stale")
      assert.equal(
        fs.existsSync(stale),
        true,
        "an expired contender keeps its file; the election ignores it",
      )
    } finally {
      await releaseCommandLease(lease)
    }
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true })
  }
})

test("callWithTimeout aborts its signal when the deadline fires", async () => {
  let signal
  let aborted = false

  await assert.rejects(
    callWithTimeout((current) => {
      signal = current
      current.addEventListener("abort", () => {
        aborted = true
      })
      return new Promise(() => {})
    }, 20),
    SideCallTimeout,
  )

  assert.equal(aborted, true)
  assert.equal(signal.aborted, true)
})

test("different OS users get different lease roots and acquire independently", async () => {
  const tmpdir = await makeRoot()
  try {
    const firstRoot = leaseRoot({ tmpdir, uid: 1001, username: "first-user" })
    const secondRoot = leaseRoot({ tmpdir, uid: 1002, username: "second-user" })
    assert.notEqual(firstRoot, secondRoot)
    assert.equal(firstRoot.includes("first-user"), false)
    assert.equal(secondRoot.includes("second-user"), false)

    const sessionID = "ses_lease_identity"
    const first = await acquireCheckLease(sessionID, { root: firstRoot })
    const second = await acquireCheckLease(sessionID, { root: secondRoot })
    assert.ok(first, "the first user must acquire in its own root")
    assert.ok(second, "the second user must acquire in its own root")
    assert.notEqual(first.path, second.path)

    await releaseCheckLease(first)
    await releaseCheckLease(second)
    assert.deepEqual(leaseFiles(leaseDirectory(sessionID, { root: firstRoot })), [])
    assert.deepEqual(leaseFiles(leaseDirectory(sessionID, { root: secondRoot })), [])
  } finally {
    await fs.promises.rm(tmpdir, { recursive: true, force: true })
  }
})

test("the lease root and session directory are owner-only", async () => {
  const tmpdir = await makeRoot()
  try {
    const root = leaseRoot({ tmpdir, uid: 2001, username: "mode-user" })
    await fs.promises.mkdir(root, { recursive: true, mode: 0o755 })
    if (process.platform !== "win32") await fs.promises.chmod(root, 0o755)

    const sessionID = "ses_lease_mode"
    const lease = await acquireCheckLease(sessionID, { root })
    assert.ok(lease)

    if (process.platform !== "win32") {
      const sessionDirectory = leaseDirectory(sessionID, { root })
      assert.equal((await fs.promises.stat(root)).mode & 0o777, 0o700)
      assert.equal((await fs.promises.stat(sessionDirectory)).mode & 0o777, 0o700)
    }

    await releaseCheckLease(lease)
  } finally {
    await fs.promises.rm(tmpdir, { recursive: true, force: true })
  }
})
