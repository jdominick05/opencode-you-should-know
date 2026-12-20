// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Pure helpers for the CLI/TUI part. No JSX and no OpenCode imports, so the
// status mapping, note view and action order can be tested with plain Node.

import { TAG_HEADS_UP, TAG_YOU_SHOULD_KNOW, formatNoteBasis, pillFor, truncateAtWord } from "./lib.js"
import { askPrompt } from "./mobile.js"

export const TUI_PANEL = "you-should-know.note"
export const TUI_COMMAND_ID = "you-should-know.open"
export const TUI_SLASH = "ysk-panel"

export const TUI_ACTIONS = Object.freeze([
  {
    id: "useful",
    key: "u",
    label: "Useful",
    description: "Deliver the note to the agent and record useful feedback.",
  },
  {
    id: "ask",
    key: "a",
    label: "Ask agent",
    description: "Deliver the note to the agent. Asking is neutral.",
  },
  {
    id: "known",
    key: "k",
    label: "Knew this",
    description: "Record the topic as known so it is not offered again.",
  },
  {
    id: "known_useful",
    key: "g",
    label: "Known, good catch",
    description:
      "Record the topic as known and keep a useful example: not offered again, but similar styles are preferred.",
  },
  {
    id: "not_useful",
    key: "n",
    label: "Not useful",
    description: "Clear the note and record not-useful feedback.",
  },
  {
    id: "dismiss",
    key: "d",
    label: "Dismiss",
    description: "Clear the note without recording a verdict.",
  },
])

function number(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function failures(status) {
  const value = number(status?.failures)
  return value === undefined ? 0 : Math.max(0, Math.round(value))
}

function failed(status) {
  return failures(status) > 0 || (number(status?.lastErrorAt) ?? 0) > (number(status?.lastSuccessAt) ?? 0)
}

function skipReason(status) {
  const skips = number(status?.skips)
  if (failed(status) || skips === undefined || skips <= 0) return ""
  return status?.skipReason === "no-context" ? "no-context" : "no-model"
}

/**
 * A stable status name for the panel. The priority mirrors the desktop pill:
 * a pending note wins, then checking, connecting, paused, scope, failure,
 * skip, and finally watching.
 *
 * @param {any} status the YskRpc status response, or undefined before the first poll
 * @param {boolean} [reachable] a status response has arrived
 */
export function statusKind(status, reachable = true) {
  if (typeof status?.note?.line === "string" && status.note.line.trim()) return "note"
  if (status?.checking) return "checking"
  if (!reachable) return "connecting"
  if (status?.enabled === false) return "paused"
  if (status?.eligible !== true) return "out-of-scope"
  if (failed(status)) return "check-failed"
  const skip = skipReason(status)
  if (skip === "no-context") return "waiting-for-context"
  if (skip) return "observer-unavailable"
  if (status?.afk === true) return "watching-afk"
  return "watching"
}

/**
 * The label/title shown by the composer slot and the panel. This reuses the
 * desktop pill formatter so the CLI cannot drift from the desktop wording.
 *
 * @param {any} status
 * @param {boolean} [reachable]
 */
export function statusView(status, reachable = true) {
  const kind = statusKind(status, reachable)
  const note = status?.note
  const pill = pillFor(
    note,
    Boolean(status?.checking),
    status?.enabled !== false,
    reachable,
    status?.eligible === true,
    failed(status),
    skipReason(status),
    status?.afk === true,
  )
  return { ...pill, kind }
}

const COMMAND_TOAST_MAX_AGE_MS = 15_000

/** Whether a `/ysk` command notice should show a TUI toast right now. */
export function shouldToastCommand(lastCommand, seenId, mountedAt, now = Date.now()) {
  if (!lastCommand || typeof lastCommand.id !== "string" || !lastCommand.id) return false
  if (lastCommand.id === seenId) return false
  const at = number(lastCommand.at) ?? 0
  if (at <= 0) return false
  if (typeof mountedAt === "number" && Number.isFinite(mountedAt) && at >= mountedAt - 2_000) {
    return true
  }
  return now - at >= 0 && now - at <= COMMAND_TOAST_MAX_AGE_MS
}

/**
 * Split a note into the panel fields. The explanation's first bold line is the
 * title; the rest stays intact as the full explanation. A note without a bold
 * title falls back to a clipped line.
 *
 * @param {{ tag?: string, line?: string, explanation?: string, basedOnAt?: number } | null | undefined} note
 */
export function noteView(note) {
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const line = String(note?.line ?? "").trim()
  const explanation = String(note?.explanation ?? "").trim()
  const titleMatch = explanation.match(/^\s*\*\*([^*\n]+)\*\*\s*(?:\n|$)/)
  const title = titleMatch ? titleMatch[1].trim() : truncateAtWord(line, 72)
  const body = titleMatch ? explanation.slice(titleMatch[0].length).trim() : explanation
  return {
    tag,
    line,
    title: title || "Pending note",
    explanation: body,
    basis: formatNoteBasis(note),
  }
}

/**
 * The prompt the TUI sends to the main agent for Useful and Ask. It reuses the
 * mobile bridge wording so delivery is identical in every client.
 *
 * @param {{ line: string, tag: string, explanation?: string, basedOnAt?: number }} note
 * @param {string} [question]
 */
export function notePrompt(note, question = "") {
  return askPrompt(note, question)
}

/**
 * What an action does. Useful and Ask deliver; Useful also records a positive
 * verdict. Known marks the topic and then clears. Known, good catch marks the
 * topic known and records a useful verdict without delivering. Not useful
 * records a negative verdict. Dismiss clears neutrally.
 *
 * @param {string} action
 */
export function actionEffect(action) {
  switch (action) {
    case "useful":
      return { action, deliver: true, ask: false, known: false, verdict: "useful" }
    case "ask":
      return { action, deliver: true, ask: true, known: false, verdict: undefined }
    case "known":
      return { action, deliver: false, ask: false, known: true, verdict: undefined }
    case "known_useful":
      return { action, deliver: false, ask: false, known: true, verdict: "known_useful" }
    case "not_useful":
      return { action, deliver: false, ask: false, known: false, verdict: "not_useful" }
    case "dismiss":
      return { action, deliver: false, ask: false, known: false, verdict: undefined }
    default:
      return undefined
  }
}

/**
 * Execute the ordered side effects for one action. The caller supplies the
 * transport, so the same sequence is testable without a TUI:
 *
 * - Useful: deliver -> clear with useful
 * - Ask: deliver -> clear with no verdict
 * - Knew this: mark known -> clear with no verdict
 * - Known, good catch: clear with known_useful (one server composite that
 *   records useful first, then marks known preserving it, so no separate
 *   mark-known step is run here and the note tag survives on the server)
 * - Not useful: clear with not_useful
 * - Dismiss: clear with no verdict
 *
 * A failed deliver or mark-known leaves the note pending; a failed clear also
 * leaves it pending (the server is the source of truth).
 *
 * @param {string} action
 * @param {{ line: string, tag: string, explanation?: string }} note
 * @param {{
 *   deliver?: (note: any, options: { ask: boolean }) => Promise<void>,
 *   markKnown?: (note: any) => Promise<void>,
 *   clear: (note: any, verdict?: "useful" | "not_useful" | "known_useful") => Promise<void>,
 * }} io
 */
export async function runAction(action, note, io) {
  const effect = actionEffect(action)
  if (!effect) throw new Error(`Unknown action: ${action}`)
  if (!String(note?.line ?? "").trim()) throw new Error("No note is pending.")
  if (typeof io?.clear !== "function") throw new Error("A clear handler is required.")

  const steps = []
  if (effect.deliver) {
    if (typeof io.deliver !== "function") throw new Error("A deliver handler is required.")
    await io.deliver(note, { ask: effect.ask })
    steps.push("delivered")
  }
  // Known, good catch folds its mark-known into the server-side known_useful
  // clear (see above), so only plain Knew this runs the separate step.
  if (effect.known && effect.verdict !== "known_useful") {
    if (typeof io.markKnown !== "function") throw new Error("A mark-known handler is required.")
    await io.markKnown(note)
    steps.push("known")
  }
  await io.clear(note, effect.verdict)
  if (effect.verdict === "known_useful") {
    steps.push("known", "feedback:useful")
  } else {
    steps.push(effect.verdict ? `feedback:${effect.verdict}` : "cleared")
  }
  return { effect, steps }
}
