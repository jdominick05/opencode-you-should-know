// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Server-only bridge to the local OpenCode HTTP API. The native mobile app
// cannot load GUI plugins, but it renders server forms and notifies for them.
// Keep this module out of the desktop `gui/` folder so the GUI stays browser-safe.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PLUGIN_NAME, TAG_HEADS_UP, TAG_YOU_SHOULD_KNOW, formatNoteBasis } from "./lib.js"

export const MOBILE_TIMEOUT_MS = 8_000

export const ACTION_OPTIONS = Object.freeze([
  { value: "useful", label: "Useful" },
  { value: "ask", label: "Ask agent" },
  { value: "know", label: "Knew this" },
  { value: "known_useful", label: "Known, good catch" },
  { value: "not_useful", label: "Not useful" },
  { value: "dismiss", label: "Dismiss" },
])

export class MobileBridgeError extends Error {
  constructor(message) {
    super(message)
    this.name = "MobileBridgeError"
  }
}

/**
 * Directory that holds the OpenCode service registration.
 *
 * @param {{ env?: Record<string, string | undefined>, home?: string }} [options]
 */
export function serviceDirectory(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? os.homedir()
  const xdg = typeof env.XDG_STATE_HOME === "string" ? env.XDG_STATE_HOME.trim() : ""
  return path.join(xdg || path.join(home, ".local", "state"), "opencode")
}

/**
 * Registration files in preference order: the channel-specific file first,
 * then the generic one.
 *
 * @param {{ env?: Record<string, string | undefined>, home?: string, channel?: string }} [options]
 */
export function serviceFileCandidates(options = {}) {
  const channel = typeof options.channel === "string" ? options.channel.trim() : ""
  const dir = serviceDirectory(options)
  const names = []
  if (channel && /^[A-Za-z0-9._-]+$/.test(channel)) names.push(`service-${channel}.json`)
  names.push("service.json")
  return names.map((name) => path.join(dir, name))
}

/**
 * Normalize the registration URL. Loopback aliases become 127.0.0.1 and any
 * credentials embedded in the URL are dropped; the password travels only in
 * the Basic auth header.
 *
 * @param {string} raw
 */
export function normalizeServiceUrl(raw) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    throw new MobileBridgeError("service registration url is invalid")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MobileBridgeError("service registration url must be http or https")
  }
  url.username = ""
  url.password = ""
  if (["0.0.0.0", "::", "[::]"].includes(url.hostname)) url.hostname = "127.0.0.1"
  const pathname = url.pathname.replace(/\/+$/, "")
  return `${url.origin}${pathname === "/" ? "" : pathname}`
}

/**
 * Parse one service registration. Errors never include the file contents.
 *
 * @param {string} text
 */
export function parseRegistration(text) {
  let value
  try {
    value = JSON.parse(String(text))
  } catch {
    throw new MobileBridgeError("service registration is not valid JSON")
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new MobileBridgeError("service registration is not an object")
  }
  if (typeof value.url !== "string" || !value.url.trim()) {
    throw new MobileBridgeError("service registration has no url")
  }
  if (typeof value.password !== "string" || !value.password) {
    throw new MobileBridgeError("service registration has no password")
  }
  return { url: normalizeServiceUrl(value.url), password: value.password }
}

/**
 * Basic auth for the local service. The service user is always `opencode`.
 *
 * @param {string} password
 */
export function basicAuth(password) {
  return `Basic ${Buffer.from(`opencode:${String(password ?? "")}`, "utf8").toString("base64")}`
}

/**
 * Read the first usable registration file. `readFile` is injectable for tests.
 *
 * @param {{
 *   candidates?: string[],
 *   env?: Record<string, string | undefined>,
 *   home?: string,
 *   channel?: string,
 *   readFile?: (file: string, encoding: string) => Promise<string | Buffer>,
 * }} [options]
 */
export async function loadServiceRegistration(options = {}) {
  const candidates = options.candidates ?? serviceFileCandidates(options)
  const readFile = options.readFile ?? fs.promises.readFile

  for (const file of candidates) {
    let text
    try {
      text = await readFile(file, "utf8")
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") continue
      throw new MobileBridgeError("service registration is unreadable")
    }
    return parseRegistration(String(text))
  }
  throw new MobileBridgeError("no OpenCode service registration found")
}

/**
 * Create a small HTTP client for the local OpenCode API.
 *
 * @param {{
 *   url: string,
 *   password: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} options
 */
export function createMobileClient(options = {}) {
  const base = normalizeServiceUrl(options.url)
  if (typeof options.password !== "string" || !options.password) {
    throw new MobileBridgeError("service registration has no password")
  }
  const authorization = basicAuth(options.password)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== "function") throw new MobileBridgeError("fetch is unavailable")
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : MOBILE_TIMEOUT_MS

  async function request(method, route, body) {
    let response
    try {
      response = await fetchImpl(`${base}${route}`, {
        method,
        headers: {
          authorization,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw new MobileBridgeError(`mobile bridge ${method} ${route} failed`)
    }

    if (!response || typeof response.ok !== "boolean") {
      throw new MobileBridgeError(`mobile bridge ${method} ${route} returned no response`)
    }
    if (!response.ok) {
      throw new MobileBridgeError(`mobile bridge ${method} ${route} returned ${response.status}`)
    }
    if (response.status === 204) return undefined

    let text
    try {
      text = await response.text()
    } catch {
      throw new MobileBridgeError("mobile bridge response could not be read")
    }
    if (!text) return undefined
    try {
      return JSON.parse(text)
    } catch {
      throw new MobileBridgeError("mobile bridge response was not JSON")
    }
  }

  return {
    url: base,
    async pushInfo() {
      const payload = await request("GET", "/api/experimental/push")
      const data = payload?.data ?? payload
      return {
        devices: Array.isArray(data?.devices) ? data.devices : [],
        settings: data?.settings,
      }
    },
    async createForm(sessionID, form) {
      const payload = await request("POST", `/api/session/${encodeURIComponent(String(sessionID))}/form`, form)
      return payload?.data ?? payload
    },
    async getForm(sessionID, formID) {
      const payload = await request(
        "GET",
        `/api/session/${encodeURIComponent(String(sessionID))}/form/${encodeURIComponent(String(formID))}`,
      )
      const detail = payload?.data ?? payload
      if (!detail || typeof detail !== "object") return undefined
      return detail.state ?? detail
    },
    async listInbox(sessionID) {
      const payload = await request("GET", `/api/session/${encodeURIComponent(String(sessionID))}/inbox`)
      const data = payload?.data ?? payload
      return Array.isArray(data) ? data : []
    },
    async cancelForm(sessionID, formID) {
      await request(
        "DELETE",
        `/api/session/${encodeURIComponent(String(sessionID))}/form/${encodeURIComponent(String(formID))}`,
      )
    },
    async cancelInbox(sessionID, inboxID) {
      await request(
        "DELETE",
        `/api/session/${encodeURIComponent(String(sessionID))}/inbox/${encodeURIComponent(String(inboxID))}`,
      )
    },
  }
}

/**
 * Discover the local service and return a client for its API.
 *
 * @param {Parameters<typeof loadServiceRegistration>[0] & {
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function discoverService(options = {}) {
  const registration = await loadServiceRegistration(options)
  return createMobileClient({
    ...options,
    url: registration.url,
    password: registration.password,
  })
}

/**
 * Read the session inbox through an existing client. Kept as a named helper
 * so the observer's stale-waiting reconciliation has one call site.
 *
 * @param {{ listInbox: (sessionID: string) => Promise<any[]> }} endpoint
 * @param {string} sessionID
 */
export async function listInbox(endpoint, sessionID) {
  if (!endpoint || typeof endpoint.listInbox !== "function") {
    throw new MobileBridgeError("mobile bridge has no inbox reader")
  }
  return endpoint.listInbox(sessionID)
}

/**
 * The server form sent to a session where a push device is registered. The
 * mobile card shows the field title and description, so the tag is the
 * visible header and the note line is the body. When the note carries a
 * basis, the description also ends with the basis line; the six actions
 * and the form schema are unchanged apart from the added choice.
 *
 * @param {{ line: string, tag: string, explanation?: string, basedOnAt?: number }} note
 */
export function formPayload(note) {
  const line = String(note?.line ?? "").trim()
  if (!line) throw new MobileBridgeError("note line is empty")
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const basis = formatNoteBasis(note)
  return {
    title: TAG_YOU_SHOULD_KNOW,
    metadata: { kind: "question", plugin: PLUGIN_NAME },
    fields: [
      {
        key: "action",
        title: tag,
        description: basis ? `${line}\n\n${basis}` : line,
        type: "string",
        options: ACTION_OPTIONS.map((option) => ({ ...option })),
        custom: false,
      },
    ],
  }
}

/**
 * Map an answer to one of the six actions. Exact `useful`, `ask`, `know`,
 * `known_useful`, `not_useful` and `dismiss` keep their meaning.
 * `known_useful` is Known, good catch: record a useful example, then mark
 * the topic known preserving it (handled server-side in that order). Any
 * other non-empty string is the host's custom answer, so it becomes an
 * `ask` with the person's text. Empty or malformed answers still become
 * `dismiss` (a neutral clear).
 *
 * @param {unknown} answer
 * @returns {"useful" | "ask" | "know" | "known_useful" | "not_useful" | "dismiss" | { action: "ask", text: string }}
 */
export function answerAction(answer) {
  let value = answer
  if (value && typeof value === "object" && !Array.isArray(value)) value = value.action
  if (Array.isArray(value)) value = value[0]
  if (typeof value !== "string") return "dismiss"
  const text = value.trim()
  const action = text.toLowerCase()
  if (action === "useful") return "useful"
  if (action === "ask") return "ask"
  if (action === "know") return "know"
  if (action === "known_useful") return "known_useful"
  if (action === "not_useful") return "not_useful"
  if (action === "dismiss") return "dismiss"
  return text ? { action: "ask", text } : "dismiss"
}

/**
 * The prompt sent when the person chooses `Ask agent` on the phone or types a
 * custom answer. `extra` is the person's own instruction, kept verbatim.
 *
 * @param {{ line: string, tag: string, explanation?: string, basedOnAt?: number }} note
 * @param {string} [extra]
 */
export function askPrompt(note, extra) {
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const line = String(note?.line ?? "").trim()
  const explanation = String(note?.explanation ?? "").trim()
  const basis = formatNoteBasis(note)
  const instruction = String(extra ?? "").trim()
  return [
    "The side observer left this note in my session:",
    "",
    `**${tag}** \u00b7 ${line}`,
    ...(explanation ? ["", explanation] : []),
    ...(basis ? ["", basis] : []),
    "",
    ...(instruction
      ? [
          "The person added this instruction:",
          "",
          instruction,
          "",
          "Address the note with that instruction in mind.",
        ]
      : ["Please explain what it means for this session, why it matters, and what I should do about it."]),
  ].join("\n")
}

/**
 * The prompt used by AFK mode. The note is handed to the main agent, which
 * triages it with its own model, session context and tools. When the AFK
 * delivery assigned a short generation-tagged note id (`options.id`, for
 * example `n17-g1`), the prompt carries `note id: n17-g1` and the agent may
 * pass that id to `you_should_know_mark_known` / `you_should_know_feedback`
 * instead of
 * reproducing the exact line; a distinctive part of the line works too and
 * typographic punctuation does not need to be exact. When the person appears
 * present (`options.present`: recent desktop/TUI presence or a recent user
 * message), the prompt drops the away wording and asks the agent to confirm
 * before any destructive or irreversible action. Without an id or presence
 * signal the away wording and the exact line/tag JSON are kept.
 *
 * @param {{ line: string, tag: string, explanation?: string, basedOnAt?: number }} note
 * @param {string | { id?: unknown, noteId?: unknown, present?: unknown, userPresent?: unknown }} [options]
 */
export function afkPrompt(note, options = {}) {
  const opts =
    typeof options === "string"
      ? { id: options }
      : options && typeof options === "object"
        ? options
        : {}
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const line = String(note?.line ?? "").trim()
  const explanation = String(note?.explanation ?? "").trim()
  const basis = formatNoteBasis(note)
  const rawId = opts.id ?? opts.noteId ?? opts.noteID ?? note?.id ?? note?.noteId
  const id =
    typeof rawId === "string" || typeof rawId === "number" ? String(rawId).trim() : ""
  const present = Boolean(opts.present ?? opts.userPresent ?? opts.isPresent)
  const feedback = (verdict) =>
    id
      ? `{"id": ${JSON.stringify(id)}, "verdict": ${JSON.stringify(verdict)}}`
      : `{"line": ${JSON.stringify(line)}, "tag": ${JSON.stringify(tag)}, "verdict": ${JSON.stringify(verdict)}}`
  const markKnown = id
    ? `{"id": ${JSON.stringify(id)}}`
    : JSON.stringify(line)
  return [
    present
      ? "The side observer left this note. The person appears to be present in this session, so triage it with them:"
      : "The side observer left this note while I am away. Triage it now:",
    "",
    `**${tag}** \u00b7 ${line}`,
    ...(explanation ? ["", explanation] : []),
    ...(basis ? ["", basis] : []),
    ...(id ? ["", `note id: ${id}`] : []),
    "",
    present
      ? "The person is present in this session. For destructive or irreversible actions, confirm with the person first before proceeding."
      : "Decide and act on your own; do not wait for me.",
    "",
    id
      ? "Pass the note id above to you_should_know_mark_known or you_should_know_feedback, or pass a distinctive part of the line as \"line\" instead; you do not need to reproduce typographic punctuation exactly."
      : "You may pass a distinctive part of the line to you_should_know_mark_known or you_should_know_feedback; you do not need to reproduce typographic punctuation exactly.",
    "",
    `- If you already knew this, call the you_should_know_mark_known tool with ${markKnown}. Then briefly say it was already known.`,
    present
      ? `- Otherwise, if it is valid and actionable, act on it now, confirming with the person first before any destructive or irreversible action. After acting, call you_should_know_feedback with ${feedback("useful")}.`
      : `- Otherwise, if it is valid and actionable, act on it now. After acting, call you_should_know_feedback with ${feedback("useful")}. Do not ask the user; they are away.`,
    `- If it is noise or not actionable, call you_should_know_feedback with ${feedback("not_useful")}, say so, and do nothing else.`,
  ].join("\n")
}

/**
 * Short, credential-free text for logs.
 *
 * @param {unknown} error
 */
export function safeError(error) {
  const raw =
    error && typeof error === "object" && "message" in error ? String(error.message) : String(error ?? "")
  return raw
    .replace(/Basic\s+\S+/gi, "Basic [redacted]")
    .replace(/\/\/[^/@\s]+@/g, "//[redacted]@")
    .slice(0, 240)
}
