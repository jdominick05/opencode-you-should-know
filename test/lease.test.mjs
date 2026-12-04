// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import {
  LEASE_PRUNE_GRACE_MS,
  LEASE_TTL_MS,
  SIDE_CALL_TIMEOUT_MS,
  acquireCheckLease,
  leaseDirectory,
  releaseCheckLease,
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

test("the lease outlives the side-call timeout", () => {
  assert.ok(LEASE_TTL_MS > SIDE_CALL_TIMEOUT_MS)
  assert.ok(LEASE_TTL_MS - SIDE_CALL_TIMEOUT_MS >= 30_000)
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
