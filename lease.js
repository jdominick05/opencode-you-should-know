// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Cross-instance per-session check lease. OpenCode can load a plugin more than
// once in one project, and `ctx.storage` is get/set only, so a read-then-write
// lease would let two instances both see it missing. `open(..., "wx")` is the
// atomic create; the file carries an owner token and an expiry so a crashed
// check can be reclaimed. Nothing session-specific is written: the path is a
// hash of the session id.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const LEASE_TTL_MS = 120_000

function leaseRoot() {
  return path.join(os.tmpdir(), "opencode-you-should-know-leases")
}

/**
 * Stable lock path for a session, keyed by a hash so the id is not on disk.
 *
 * @param {string} sessionID
 * @param {{ root?: string }} [options]
 */
export function leasePath(sessionID, options = {}) {
  const root = options.root ?? leaseRoot()
  const digest = crypto.createHash("sha256").update(String(sessionID ?? ""), "utf8").digest("hex")
  return path.join(root, `${digest.slice(0, 32)}.lease`)
}

async function readLease(lockPath, ttl) {
  let text
  try {
    text = await fs.promises.readFile(lockPath, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return { missing: true }
    return { unreadable: true }
  }

  try {
    const value = JSON.parse(text)
    if (
      value &&
      typeof value === "object" &&
      typeof value.expiresAt === "number" &&
      Number.isFinite(value.expiresAt)
    ) {
      return { live: value.expiresAt > Date.now(), expiresAt: value.expiresAt }
    }
  } catch {}

  // Another writer can be observed between its create and its write. A fresh
  // file still blocks; an old unparseable file is treated as stale.
  try {
    const stat = await fs.promises.stat(lockPath)
    return { live: stat.mtimeMs + ttl > Date.now() }
  } catch (error) {
    if (error?.code === "ENOENT") return { missing: true }
    return { unreadable: true }
  }
}

/**
 * Try to take the per-session lease. Returns null when another live lease
 * holds it or the lock cannot be read or written. An expired lease is removed
 * once and the create is retried once.
 *
 * @param {string} sessionID
 * @param {{ root?: string, path?: string, owner?: string, ttlMs?: number }} [options]
 */
export async function acquireCheckLease(sessionID, options = {}) {
  const ttl =
    Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? Number(options.ttlMs) : LEASE_TTL_MS
  const lockPath = options.path ?? leasePath(sessionID, options)
  const owner =
    typeof options.owner === "string" && options.owner ? options.owner : crypto.randomUUID()

  try {
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true })
  } catch {
    return null
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const expiresAt = Date.now() + ttl
    let handle = null
    try {
      handle = await fs.promises.open(lockPath, "wx", 0o600)
    } catch (error) {
      if (error?.code !== "EEXIST") return null
    }

    if (handle) {
      try {
        await handle.writeFile(JSON.stringify({ owner, expiresAt }), "utf8")
        return { path: lockPath, owner, expiresAt, ttlMs: ttl }
      } catch {
        try {
          await fs.promises.unlink(lockPath)
        } catch {}
        return null
      } finally {
        try {
          await handle.close()
        } catch {}
      }
    }

    const current = await readLease(lockPath, ttl)
    if (current.missing) continue
    if (current.unreadable || current.live) return null

    // The previous owner never released (crash or a hung check). Remove the
    // stale file and retry the atomic create once.
    try {
      await fs.promises.unlink(lockPath)
    } catch (error) {
      if (error?.code !== "ENOENT") return null
    }
  }

  return null
}

/**
 * Release a lease only when the file still names this owner, so a reclaimed
 * lease is never deleted by its old instance.
 *
 * @param {{ path?: string, owner?: string } | null | undefined} lease
 */
export async function releaseCheckLease(lease) {
  const lockPath = typeof lease?.path === "string" ? lease.path : ""
  const owner = typeof lease?.owner === "string" ? lease.owner : ""
  if (!lockPath || !owner) return false

  try {
    const text = await fs.promises.readFile(lockPath, "utf8")
    const value = JSON.parse(text)
    if (value?.owner !== owner) return false
    await fs.promises.unlink(lockPath)
    return true
  } catch {
    return false
  }
}
