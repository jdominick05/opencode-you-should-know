// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Pure model for the Psychoscript desktop GUI part. It imports no host, no
// Node-only module and no browser/native code, so the pill/status mapping,
// note attachment copy, RPC response decoding and action sequences can be
// tested with plain Node.

export const RPC_ID = "you-should-know"
export const TAG_HEADS_UP = "Heads up"
export const TAG_YOU_SHOULD_KNOW = "You should know"
export const POLL_SECONDS = 1.5
export const PRESENCE_SECONDS = 30
export const COMMAND_TOAST_MAX_AGE_MS = 15_000
export const NO_OUTCOME = Object.freeze({ failures: 0, skips: 0 })

export const GUI_ACTIONS = Object.freeze([
  Object.freeze({
    id: "useful",
    label: "Useful",
    variant: "contrast",
  }),
  Object.freeze({
    id: "ask",
    label: "Ask agent",
    variant: "neutral",
  }),
  Object.freeze({
    id: "known",
    label: "Knew this",
    variant: "neutral",
  }),
  Object.freeze({
    id: "known_useful",
    label: "Known, good catch",
    variant: "neutral",
  }),
  Object.freeze({
    id: "not_useful",
    label: "Not useful",
    variant: "ghost",
  }),
  Object.freeze({
    id: "dismiss",
    label: "Dismiss",
    variant: "ghost",
  }),
])

const PILL_DESCRIPTIONS = Object.freeze({
  checking: "The side observer is checking this session now.",
  connecting:
    "The observer server is not reachable. This pill updates when a status response arrives.",
  paused: "Automatic checks are off. Run /ysk enabled on to resume.",
  "out-of-scope":
    "This project is outside the observer's scope. Add it to projects or remove it from exclude to enable watching.",
  "check-failed":
    "The last observer check failed. Watching means the server is connected and this session is eligible, not that checks succeed.",
  "waiting-for-context":
    "The session does not have enough transcript for a check yet. The observer is waiting for context.",
  "observer-unavailable":
    "The observer could not find a usable model for the side call, so no note can be produced.",
  "watching-afk":
    "AFK mode is on: new notes go straight to the main agent instead of waiting here. Run /ysk afk off when you are back.",
  watching:
    "The side observer is watching this session. Notes appear here when something matters.",
})

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/** Clip a label to a character budget, counting code points. */
export function clipText(value, max) {
  const chars = [...String(value ?? "")]
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}\u2026`
}

/** Normalize a note line for "is this the same note" comparisons. */
export function noteKey(line) {
  return String(line ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?\u2026]+$/, "")
    .trim()
}

/** Render the optional "based on" timestamp line of a note. */
export function formatNoteBasis(note) {
  const value = note?.basedOnAt
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return ""
  try {
    return `Based on the session up to ${new Date(value).toISOString()}`
  } catch {
    return ""
  }
}

function statusNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function statusCount(value) {
  const number = statusNumber(value)
  return number === undefined ? 0 : Math.max(0, Math.round(number))
}

export function formatTime(value) {
  if (!value) return "never"
  try {
    return new Date(value).toLocaleString()
  } catch {
    return "unknown"
  }
}

/** Normalize the health/outcome fields of a status response. */
export function normalizeOutcome(status) {
  const lastSuccessAt = statusNumber(status?.lastSuccessAt)
  const lastErrorAt = statusNumber(status?.lastErrorAt)
  const lastSkipAt = statusNumber(status?.lastSkipAt)
  const skipReason =
    status?.skipReason === "no-context" || status?.skipReason === "no-model"
      ? status.skipReason
      : undefined
  return {
    failures: statusCount(status?.failures),
    skips: statusCount(status?.skips),
    ...(lastSuccessAt !== undefined ? { lastSuccessAt } : {}),
    ...(lastErrorAt !== undefined ? { lastErrorAt } : {}),
    ...(typeof status?.lastError === "string" && status.lastError
      ? { lastError: status.lastError }
      : {}),
    ...(lastSkipAt !== undefined ? { lastSkipAt } : {}),
    ...(skipReason ? { skipReason } : {}),
  }
}

export function failedOutcome(outcome) {
  const current = outcome ?? NO_OUTCOME
  return (
    (current.failures ?? 0) > 0 ||
    (current.lastErrorAt ?? 0) > (current.lastSuccessAt ?? 0)
  )
}

export function skipOutcome(outcome) {
  const current = outcome ?? NO_OUTCOME
  if (failedOutcome(current) || (current.skips ?? 0) <= 0) return ""
  return current.skipReason === "no-context" ? "no-context" : "no-model"
}

/** Keep only the note fields the GUI renders. A note needs a non-empty line. */
export function normalizeNote(note) {
  if (!isRecord(note)) return undefined
  if (typeof note.line !== "string" || !note.line) return undefined
  return {
    ...(typeof note.tag === "string" ? { tag: note.tag } : {}),
    line: note.line,
    ...(typeof note.explanation === "string" ? { explanation: note.explanation } : {}),
    ...(typeof note.basedOnAt === "number" && Number.isFinite(note.basedOnAt)
      ? { basedOnAt: note.basedOnAt }
      : {}),
  }
}

/** Keep only the fields of the latest `/ysk` command notice the GUI renders. */
export function normalizeCommandNotice(value) {
  if (!isRecord(value)) return undefined
  const id = typeof value.id === "string" ? value.id.trim() : ""
  const summary = typeof value.summary === "string" ? value.summary.trim() : ""
  const body = typeof value.body === "string" ? value.body.trim() : ""
  const kind =
    value.kind === "ok" || value.kind === "error" || value.kind === "info" ? value.kind : ""
  const at = statusNumber(value.at)
  if (!id || !summary || !body || !kind || at === undefined || at <= 0) return undefined
  return { id, summary, body, kind, at }
}

/** Whether a `/ysk` command notice should pop a toast right now. */
export function shouldToastCommand(lastCommand, seenId, mountedAt, now = Date.now()) {
  if (!lastCommand || typeof lastCommand.id !== "string" || !lastCommand.id) return false
  if (lastCommand.id === seenId) return false
  const at = statusNumber(lastCommand.at) ?? 0
  if (at <= 0) return false
  if (typeof mountedAt === "number" && Number.isFinite(mountedAt) && at >= mountedAt - 2_000) {
    return true
  }
  return now - at >= 0 && now - at <= COMMAND_TOAST_MAX_AGE_MS
}

/** Compact header badge for the Desktop status popover. */
export function statusBadgeFor(info) {
  switch (info?.kind) {
    case "watching":
      return { text: "Watching", variant: "success" }
    case "watching-afk":
      return { text: "AFK", variant: "warning" }
    case "checking":
      return { text: "Checking", variant: "accent" }
    case "paused":
      return { text: "Paused", variant: "neutral" }
    case "out-of-scope":
      return { text: "Out of scope", variant: "neutral" }
    case "check-failed":
      return { text: "Check failed", variant: "warning" }
    case "observer-unavailable":
      return { text: "No model", variant: "warning" }
    case "waiting-for-context":
      return { text: "Waiting", variant: "neutral" }
    default:
      return { text: "Connecting", variant: "neutral" }
  }
}

/** Normalize one status payload into the fields the GUI stores. */
export function normalizeStatus(status) {
  const record = isRecord(status) ? status : {}
  return {
    checking: Boolean(record.checking),
    enabled: record.enabled !== false,
    eligible: record.eligible === true,
    afk: record.afk === true,
    outcome: normalizeOutcome(record),
    lastCommand: normalizeCommandNotice(record.lastCommand),
    note: normalizeNote(record.note),
  }
}

/**
 * Apply one successful status response. A response that started before the
 * note was cleared must not put the cleared note back: compare the request
 * generation with the current state generation before touching `note`.
 */
export function applyStatusSuccess(state, status, requestGeneration) {
  const normalized = normalizeStatus(status)
  const note =
    requestGeneration === state?.generation ? normalized.note : state?.note
  return {
    reachable: true,
    checking: normalized.checking,
    enabled: normalized.enabled,
    eligible: normalized.eligible,
    afk: normalized.afk,
    outcome: normalized.outcome,
    lastCommand: normalized.lastCommand,
    note,
  }
}

/** An RPC failure means the server is unreachable; it must stop claiming checking. */
export function applyStatusFailure() {
  return { reachable: false, checking: false }
}

/**
 * Clear the note after a successful action. A newer note that arrived while the
 * action was in flight survives; every action still advances the generation so
 * stale in-flight status responses cannot resurrect the old note.
 */
export function clearNoteOnSuccess(state, line) {
  const generation = (state?.generation ?? 0) + 1
  const current = state?.note
  if (line && current && noteKey(current.line) !== noteKey(line)) {
    return { generation, note: current }
  }
  return { generation, note: undefined }
}

/** Stable signature of the fields that affect the pill or menu. */
export function sessionSignature(state) {
  return JSON.stringify([
    state?.reachable === true,
    Boolean(state?.checking),
    state?.enabled !== false,
    state?.eligible === true,
    state?.afk === true,
    state?.outcome ?? NO_OUTCOME,
    state?.lastCommand ?? null,
    state?.note ?? null,
    state?.busy === true,
  ])
}

/**
 * The single source of truth for the pill states, their priority and their
 * health colour. Watching is only green when the server answered, the
 * observer is enabled, the session is eligible, no check is running and no
 * failure or skip is recorded.
 */
export function guiPillInfo(state) {
  const note = state?.note
  const line = typeof note?.line === "string" ? note.line : ""
  const checking = Boolean(state?.checking)
  const reachable = state?.reachable === true
  const enabled = state?.enabled !== false
  const eligible = state?.eligible === true
  const afk = state?.afk === true
  const outcome = state?.outcome ?? NO_OUTCOME
  const failed = failedOutcome(outcome)
  const skip = skipOutcome(outcome)

  if (line) {
    const headsUp = note?.tag === TAG_HEADS_UP
    const tag = headsUp ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
    return {
      kind: "note",
      label: `${tag} \u00b7 ${clipText(line, 36)}`,
      icon: headsUp ? "warning" : "info",
      ...(headsUp ? { tone: "warning" } : {}),
      title: `${tag}: ${line}`,
      description: "",
      failed: false,
      skip: false,
    }
  }

  if (checking) {
    return {
      kind: "checking",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 checking\u2026`,
      icon: "info",
      tone: "accent",
      title: "You should know is reviewing this session",
      description: PILL_DESCRIPTIONS.checking,
      failed: false,
      skip: false,
    }
  }

  if (!reachable) {
    return {
      kind: "connecting",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 connecting\u2026`,
      icon: "info",
      title: "You should know is connecting to the server",
      description: PILL_DESCRIPTIONS.connecting,
      failed: false,
      skip: false,
    }
  }

  if (!enabled) {
    return {
      kind: "paused",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 paused`,
      icon: "info",
      title: "You should know is paused",
      description: PILL_DESCRIPTIONS.paused,
      failed: false,
      skip: false,
    }
  }

  if (!eligible) {
    return {
      kind: "out-of-scope",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 out of scope`,
      icon: "info",
      title: "You should know is not watching this project",
      description: PILL_DESCRIPTIONS["out-of-scope"],
      failed: false,
      skip: false,
    }
  }

  if (failed) {
    return {
      kind: "check-failed",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 check failed`,
      icon: "warning",
      tone: "warning",
      title: "The last observer check failed",
      description: PILL_DESCRIPTIONS["check-failed"],
      failed: true,
      skip: false,
    }
  }

  if (skip === "no-context") {
    return {
      kind: "waiting-for-context",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 waiting for context`,
      icon: "info",
      title: "You should know is waiting for context",
      description: PILL_DESCRIPTIONS["waiting-for-context"],
      failed: false,
      skip: true,
    }
  }

  if (skip) {
    return {
      kind: "observer-unavailable",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 observer unavailable`,
      icon: "warning",
      tone: "warning",
      title: "The observer has no model available",
      description: PILL_DESCRIPTIONS["observer-unavailable"],
      failed: false,
      skip: true,
    }
  }

  if (afk) {
    return {
      kind: "watching-afk",
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 watching \u00b7 AFK`,
      icon: "warning",
      tone: "warning",
      title: "You should know is watching this session in AFK mode",
      description: PILL_DESCRIPTIONS["watching-afk"],
      failed: false,
      skip: false,
    }
  }

  return {
    kind: "watching",
    label: `${TAG_YOU_SHOULD_KNOW} \u00b7 watching`,
    icon: "circle-check",
    tone: "success",
    title: "You should know is watching this session",
    description: PILL_DESCRIPTIONS.watching,
    failed: false,
    skip: false,
  }
}

/** Only the fields `ComposerPillView` accepts. */
export function guiPillView(state) {
  const info = guiPillInfo(state)
  return {
    label: info.label,
    icon: info.icon,
    ...(info.tone ? { tone: info.tone } : {}),
    title: info.title,
  }
}

/** The structured note attachment payload for `Composer.AttachNote`. */
export function noteAttachment(note, origin = RPC_ID) {
  const tag =
    typeof note?.tag === "string" && note.tag ? note.tag : TAG_YOU_SHOULD_KNOW
  const line = typeof note?.line === "string" ? note.line : ""
  const explanation = typeof note?.explanation === "string" ? note.explanation : ""
  const basis = formatNoteBasis(note)
  return {
    title: line,
    text: [`${tag}: ${line}`, explanation, basis].filter(Boolean).join("\n\n"),
    origin,
  }
}

/**
 * Decode a `ServerResponse` returned by `Server.RpcAsync`. The server RPC
 * route returns `{ output }`; some hosts/endpoints nest it as `data.output`.
 * A failure keeps the server's error text for the toast.
 */
export function unwrapServerResponse(response) {
  if (!isRecord(response)) {
    return { ok: false, error: "No response from the observer server." }
  }
  if (response.ok !== true) {
    const error =
      typeof response.error === "string" && response.error.trim()
        ? response.error.trim()
        : typeof response.text === "string" && response.text.trim()
          ? clipText(response.text.trim(), 300)
          : typeof response.status === "number" && response.status > 0
            ? `HTTP ${response.status}`
            : "Request failed."
    return { ok: false, error }
  }
  let data = response.json
  if (isRecord(data)) {
    if ("output" in data) {
      data = data.output
    } else if (isRecord(data.data) && "output" in data.data) {
      data = data.data.output
    }
  }
  return { ok: true, data }
}

function isStatusPayload(value) {
  return (
    isRecord(value) &&
    (typeof value.checking === "boolean" ||
      typeof value.eligible === "boolean" ||
      typeof value.failures === "number" ||
      "note" in value)
  )
}

export function decodeStatusResponse(response) {
  const unwrapped = unwrapServerResponse(response)
  if (!unwrapped.ok) return unwrapped
  if (!isStatusPayload(unwrapped.data)) {
    return { ok: false, error: "Invalid status response." }
  }
  return { ok: true, status: unwrapped.data }
}

export function decodeActionResponse(response) {
  const unwrapped = unwrapServerResponse(response)
  if (!unwrapped.ok) return unwrapped
  if (isRecord(unwrapped.data) && unwrapped.data.ok === false) {
    const error =
      typeof unwrapped.data.error === "string" && unwrapped.data.error
        ? unwrapped.data.error
        : "Request was refused."
    return { ok: false, error }
  }
  return { ok: true }
}

export function guiActionEffect(actionId) {
  switch (actionId) {
    case "useful":
      return { action: actionId, deliver: true, markKnown: false, verdict: "useful" }
    case "ask":
      return { action: actionId, deliver: true, markKnown: false, verdict: undefined }
    case "known":
      return { action: actionId, deliver: false, markKnown: true, verdict: undefined }
    case "known_useful":
      return {
        action: actionId,
        deliver: false,
        markKnown: false,
        verdict: "known_useful",
      }
    case "not_useful":
      return {
        action: actionId,
        deliver: false,
        markKnown: false,
        verdict: "not_useful",
      }
    case "dismiss":
      return { action: actionId, deliver: false, markKnown: false, verdict: undefined }
    default:
      return undefined
  }
}

/**
 * Execute one GUI note action in order:
 * - Useful: attach + focus -> dismiss with useful
 * - Ask agent: attach + focus -> dismiss with no verdict
 * - Knew this: markKnown (the server clears the desktop note)
 * - Known, good catch: dismiss with known_useful (server composite)
 * - Not useful: dismiss with not_useful
 * - Dismiss: dismiss with no verdict
 *
 * Any failure throws before the caller clears the local note, so the note
 * stays pending for a retry. Attach failure stops before any RPC write.
 */
export async function runGuiAction(actionId, note, io) {
  const effect = guiActionEffect(actionId)
  if (!effect) throw new Error(`Unknown action: ${actionId}`)
  if (!String(note?.line ?? "").trim()) throw new Error("No note is pending.")
  if (typeof io?.dismiss !== "function") throw new Error("A dismiss handler is required.")

  const steps = []
  if (effect.deliver) {
    if (typeof io?.attach !== "function") throw new Error("An attach handler is required.")
    const attached = await io.attach(note)
    if (attached === false || attached === null || attached === undefined) {
      throw new Error("Could not attach the note to the composer.")
    }
    steps.push("attached")
  }
  if (effect.markKnown) {
    if (typeof io?.markKnown !== "function") {
      throw new Error("A mark-known handler is required.")
    }
    await io.markKnown(note)
    steps.push("known")
  }
  if (!effect.markKnown) {
    await io.dismiss(note, effect.verdict)
    if (effect.verdict === "known_useful") {
      steps.push("known", "feedback:useful")
    } else if (effect.verdict === "useful") {
      steps.push("feedback:useful")
    } else if (effect.verdict === "not_useful") {
      steps.push("feedback:not_useful")
    } else {
      steps.push("cleared")
    }
  } else {
    steps.push("cleared")
  }
  return { effect, steps }
}
