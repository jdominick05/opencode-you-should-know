// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Settings overrides and the `/ysk` command. No OpenCode imports here so the
// parser, bounds and status text can be tested with plain Node.

export const SETTINGS_KEY = "settings"
export const SETTINGS_VERSION = 1
export const SETTINGS_WRITE_KEY = "settings:write"

/**
 * Same bounds as `readOptions` in index.ts. Integer overrides outside these
 * ranges are refused instead of clamped, so a typo cannot silently change the
 * observer's cost or scope.
 */
export const SETTING_LIMITS = {
  every: { min: 2, max: 100 },
  minMessages: { min: 2, max: 100 },
  maxChecks: { min: 0, max: 200 },
  maxTranscriptChars: { min: 8_000, max: 200_000 },
}

export const SETTING_KEYS = [
  "enabled",
  "mobileForms",
  "afk",
  "observerModel",
  "observerFallbackModel",
  "every",
  "minMessages",
  "maxChecks",
  "maxTranscriptChars",
  "projects",
  "exclude",
]

const BOOLEAN_KEYS = new Set(["enabled", "mobileForms", "afk"])
const INTEGER_KEYS = new Set(["every", "minMessages", "maxChecks", "maxTranscriptChars"])
const LIST_KEYS = new Set(["projects", "exclude"])
const MODEL_KEYS = new Set(["observerModel", "observerFallbackModel"])

const COMMAND_ALIASES = {
  maxchecks: "maxChecks",
  transcript: "maxTranscriptChars",
  maxtranscriptchars: "maxTranscriptChars",
  every: "every",
  minmessages: "minMessages",
  mobileforms: "mobileForms",
  afk: "afk",
  observermodel: "observerModel",
  observerfallbackmodel: "observerFallbackModel",
  enabled: "enabled",
  projects: "projects",
  exclude: "exclude",
}

const LABELS = {
  enabled: "enabled",
  mobileForms: "mobile forms",
  afk: "afk",
  observerModel: "observer model",
  observerFallbackModel: "observer fallback model",
  every: "every",
  minMessages: "minMessages",
  maxChecks: "maxChecks",
  maxTranscriptChars: "transcript",
  projects: "projects allowlist",
  exclude: "exclude",
}

const USAGE = {
  enabled: "/ysk enabled on|off",
  mobileForms: "/ysk mobileForms on|off",
  afk: "/ysk afk on|off",
  observerModel: "/ysk observerModel <provider/model>",
  observerFallbackModel: "/ysk observerFallbackModel <provider/model>",
  every: "/ysk every <2-100>",
  minMessages: "/ysk minMessages <2-100>",
  maxChecks: "/ysk maxChecks <0-200> (0 = unlimited)",
  maxTranscriptChars: "/ysk transcript <8000-200000>",
  projects: "/ysk projects add|remove|set <absolute path>",
  exclude: "/ysk exclude add|remove|set <absolute path>",
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function modelPart(value) {
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!text) return undefined
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return undefined
  return text
}

function rawModelPart(value) {
  if (typeof value !== "string" || !value) return undefined
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return undefined
  return value
}

/**
 * Normalise an observer model reference. Config and `/ysk` both accept a
 * `"providerID/modelID"` string (split at the first `/`, with an optional
 * `#variant` suffix) or `{ providerID, id, variant? }`. The returned object is
 * the shape `generate.text` expects. Absent, empty or invalid input returns
 * undefined so the caller can fall back to the session model.
 *
 * @param {unknown} value
 * @returns {{ providerID: string, id: string, variant?: string } | undefined}
 */
export function normalizeModelRef(value) {
  if (typeof value === "string") {
    const text = value.trim()
    if (!text) return undefined
    const slash = text.indexOf("/")
    if (slash <= 0 || slash === text.length - 1) return undefined
    const providerID = rawModelPart(text.slice(0, slash))
    let id = text.slice(slash + 1)
    let variant
    const hash = id.indexOf("#")
    if (hash >= 0) {
      variant = rawModelPart(id.slice(hash + 1))
      id = id.slice(0, hash)
      if (!variant) return undefined
    }
    const modelID = rawModelPart(id)
    if (!providerID || !modelID) return undefined
    return { providerID, id: modelID, ...(variant ? { variant } : {}) }
  }
  if (!isPlainObject(value)) return undefined
  const providerID = modelPart(value.providerID)
  const id = modelPart(value.id)
  if (!providerID || !id) return undefined
  if (value.variant === undefined || value.variant === null || value.variant === "") {
    return { providerID, id }
  }
  const variant = modelPart(value.variant)
  if (!variant) return undefined
  return { providerID, id, variant }
}

/**
 * The `provider/model` form shown by status and confirmations. A variant is
 * appended as `#variant`; no machine path or secret is included.
 *
 * @param {{ providerID?: unknown, id?: unknown, variant?: unknown } | undefined} value
 */
export function formatModelRef(value) {
  const providerID = typeof value?.providerID === "string" ? value.providerID : ""
  const id = typeof value?.id === "string" ? value.id : ""
  if (!providerID || !id) return ""
  const variant = typeof value?.variant === "string" && value.variant ? `#${value.variant}` : ""
  return `${providerID}/${id}${variant}`
}

/**
 * A bounded integer, or undefined when the value is not an exact integer in
 * range. Unlike `readOptions`, this never clamps: command validation must
 * refuse a bad value rather than accept a nearby one.
 *
 * @param {unknown} value
 * @param {{ min: number, max: number }} limit
 */
export function boundedInteger(value, limit) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  if (!Number.isSafeInteger(value)) return undefined
  if (value < limit.min || value > limit.max) return undefined
  return value
}

/**
 * An absolute POSIX, drive-letter or UNC path. Paths are kept as the person
 * typed them; scope matching normalises separators and case later.
 *
 * @param {string} value
 */
export function isAbsolutePath(value) {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text) return false
  if (/[\u0000-\u001f\u007f]/.test(text)) return false
  if (text.startsWith("/")) return true
  if (/^[A-Za-z]:[\\/]/.test(text)) return true
  if (/^\\\\[^\\]/.test(text)) return true
  return false
}

function normalizePathEntry(value) {
  if (typeof value !== "string") return undefined
  let text = value.trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      text = text.slice(1, -1).trim()
    }
  }
  return isAbsolutePath(text) ? text : undefined
}

/**
 * Validate one stored or parsed override. Returns undefined for an invalid
 * value so a corrupt storage entry cannot widen scope or the budget.
 *
 * @param {string} key
 * @param {unknown} value
 */
export function normalizeOverride(key, value) {
  if (BOOLEAN_KEYS.has(key)) {
    return typeof value === "boolean" ? value : undefined
  }
  if (INTEGER_KEYS.has(key)) {
    return boundedInteger(value, SETTING_LIMITS[key])
  }
  if (LIST_KEYS.has(key)) {
    if (!Array.isArray(value)) return undefined
    const seen = new Set()
    const list = []
    for (const item of value) {
      const path = normalizePathEntry(item)
      if (!path) return undefined
      const folded = path.replace(/\\/g, "/").toLowerCase()
      if (seen.has(folded)) continue
      seen.add(folded)
      list.push(path)
    }
    return list
  }
  if (MODEL_KEYS.has(key)) {
    return normalizeModelRef(value)
  }
  return undefined
}

/**
 * Read the versioned settings record. A missing, older or corrupt record is
 * treated as no overrides; the config remains the default.
 *
 * @param {unknown} raw
 * @returns {{ version: number, updatedAt: number, overrides: Record<string, unknown> }}
 */
export function readSettings(raw) {
  const empty = { version: SETTINGS_VERSION, updatedAt: 0, overrides: {} }
  if (!isPlainObject(raw) || raw.version !== SETTINGS_VERSION) return empty
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? Math.floor(raw.updatedAt)
      : 0
  const overrides = {}
  if (isPlainObject(raw.overrides)) {
    for (const key of SETTING_KEYS) {
      if (!hasOwn(raw.overrides, key)) continue
      const value = normalizeOverride(key, raw.overrides[key])
      if (value !== undefined) overrides[key] = value
    }
  }
  return { version: SETTINGS_VERSION, updatedAt, overrides }
}

/**
 * Apply the overrides over the config options without mutating either input.
 *
 * @template {Record<string, any>} T
 * @param {T} base
 * @param {Record<string, unknown>} overrides
 * @returns {T}
 */
export function applyOverrides(base, overrides) {
  const result = { ...base }
  for (const key of SETTING_KEYS) {
    if (!hasOwn(overrides, key)) continue
    const value = normalizeOverride(key, overrides[key])
    if (value === undefined) continue
    result[key] = Array.isArray(value) ? [...value] : isPlainObject(value) ? { ...value } : value
  }
  return result
}

/**
 * Merge a change over the latest stored overrides. A `null` patch value removes
 * that override. `updatedAt` is monotonic even when the clock moves backwards or
 * two instances write in the same millisecond.
 *
 * @param {{ updatedAt?: number, overrides?: Record<string, unknown> }} latest
 * @param {Record<string, unknown>} patch
 */
export function mergeSettings(latest, patch) {
  const current = readSettings({
    version: SETTINGS_VERSION,
    updatedAt: latest?.updatedAt ?? 0,
    overrides: latest?.overrides ?? {},
  })
  const overrides = { ...current.overrides }
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!SETTING_KEYS.includes(key)) continue
    if (value === null || value === undefined) {
      delete overrides[key]
      continue
    }
    const normalized = normalizeOverride(key, value)
    if (normalized !== undefined) overrides[key] = normalized
  }
  const now = Date.now()
  return {
    version: SETTINGS_VERSION,
    updatedAt: Math.max(now, current.updatedAt + 1),
    overrides,
  }
}

function splitFirst(text, count) {
  const parts = []
  let rest = text
  for (let index = 0; index < count; index++) {
    const at = rest.search(/\s/)
    if (at < 0) {
      parts.push(rest)
      rest = ""
      break
    }
    parts.push(rest.slice(0, at))
    rest = rest.slice(at).trimStart()
  }
  return { parts, rest }
}

function commandKey(token) {
  if (!token) return undefined
  return COMMAND_ALIASES[token.toLowerCase()]
}

function usageFor(key) {
  return USAGE[key] ?? "/ysk help"
}

function error(message, key) {
  return { kind: "error", message, usage: usageFor(key) }
}

function parseInteger(key, value) {
  if (!/^-?\d+$/.test(value)) {
    return error(`${LABELS[key]} must be an integer from ${SETTING_LIMITS[key].min} to ${SETTING_LIMITS[key].max}.`, key)
  }
  const number = Number(value)
  if (boundedInteger(number, SETTING_LIMITS[key]) === undefined) {
    return error(`${LABELS[key]} must be an integer from ${SETTING_LIMITS[key].min} to ${SETTING_LIMITS[key].max}.`, key)
  }
  return { kind: "set", key, value: number }
}

function parseBoolean(key, value) {
  const text = String(value ?? "").toLowerCase()
  if (text !== "on" && text !== "off") {
    return error(`${LABELS[key]} must be on or off.`, key)
  }
  return { kind: "set", key, value: text === "on" }
}

function parseList(key, action, path) {
  const op = String(action ?? "").toLowerCase()
  if (op !== "add" && op !== "remove" && op !== "set") {
    return error(`${LABELS[key]} needs add, remove or set.`, key)
  }
  const value = normalizePathEntry(path)
  if (!value) return error("Path must be absolute.", key)
  return { kind: "list", key, op, path: value }
}

/**
 * All slash commands registered by the plugin: the root `/ysk` command plus
 * one namespaced `/ysk:*` command for every setting and action so users can
 * discover and autocomplete every form directly in OpenCode's slash picker.
 */
export const YSK_COMMANDS = Object.freeze([
  Object.freeze({
    name: "ysk",
    prefix: "",
    description: "View or change You should know observer settings",
  }),
  Object.freeze({
    name: "ysk:status",
    prefix: "status",
    description: "Show effective You should know settings and checks used",
  }),
  Object.freeze({
    name: "ysk:help",
    prefix: "help",
    description: "Show all You should know /ysk command forms",
  }),
  Object.freeze({
    name: "ysk:memory",
    prefix: "memory",
    description: "Show feedback memory counts and stale-dropped notes",
  }),
  Object.freeze({
    name: "ysk:enabled",
    prefix: "enabled",
    description: "Turn automatic observer checks on or off (on|off)",
  }),
  Object.freeze({
    name: "ysk:mobileForms",
    prefix: "mobileForms",
    description: "Turn mobile server question forms on or off (on|off)",
  }),
  Object.freeze({
    name: "ysk:afk",
    prefix: "afk",
    description: "Turn AFK mode on or off (on|off; routes notes to the main agent)",
  }),
  Object.freeze({
    name: "ysk:observerModel",
    prefix: "observerModel",
    description: "Set the observer side-call model (<provider/model>)",
  }),
  Object.freeze({
    name: "ysk:observerFallbackModel",
    prefix: "observerFallbackModel",
    description: "Set the fallback observer model (<provider/model>)",
  }),
  Object.freeze({
    name: "ysk:every",
    prefix: "every",
    description: "Set new assistant messages between checks (<2-100>)",
  }),
  Object.freeze({
    name: "ysk:minMessages",
    prefix: "minMessages",
    description: "Set assistant messages before the first check (<2-100>)",
  }),
  Object.freeze({
    name: "ysk:maxChecks",
    prefix: "maxChecks",
    description: "Set per-session check cap (<0-200>; 0 = unlimited)",
  }),
  Object.freeze({
    name: "ysk:transcript",
    prefix: "transcript",
    description: "Set transcript character cap (<8000-200000>)",
  }),
  Object.freeze({
    name: "ysk:projects",
    prefix: "projects",
    description: "Edit project allowlist (add|remove|set <absolute path>)",
  }),
  Object.freeze({
    name: "ysk:exclude",
    prefix: "exclude",
    description: "Edit project exclusion list (add|remove|set <absolute path>)",
  }),
  Object.freeze({
    name: "ysk:reset",
    prefix: "reset",
    description: "Reset one setting or all overrides to opencode.json ([key|all])",
  }),
  Object.freeze({
    name: "ysk:reset-memory",
    prefix: "reset memory",
    description: "Clear useful/dismissed feedback examples and stale-dropped notes",
  }),
])

function escapeRegex(value) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Normalize the text a host passes to `/ysk` or a namespaced `/ysk:*` command
 * into the canonical argument string `parseCommand` expects. Desktop hosts pass
 * arguments only; some TUI hosts include the leading `/<name>` prefix.
 *
 * @param {string} commandName
 * @param {string} prefix
 * @param {string} text
 */
export function subcommandText(commandName, prefix, text) {
  const name = String(commandName ?? "ysk").trim() || "ysk"
  const pattern = new RegExp(`^\\s*\\/${escapeRegex(name)}(?:\\s+|$)`, "i")
  let args = String(text ?? "").replace(pattern, "").trim()
  if (name.toLowerCase() === "ysk") {
    args = commandText(args)
  }
  const head = String(prefix ?? "").trim()
  if (!head) return args
  return args ? `${head} ${args}` : head
}

/**
 * Normalize the text a host passes to the `/ysk` command. Desktop hosts pass
 * the arguments only; some TUI hosts include the command prefix. Both forms
 * must reach the same parser.
 *
 * @param {string} text
 */
export function commandText(text) {
  return String(text ?? "").replace(/^\s*\/ysk(?:\s+|$)/i, "").trim()
}

/**
 * Parse the text after `/ysk`. Empty text is status; `status` is accepted as
 * an explicit alias. Unknown input is an error with a short usage line. The
 * parser never touches storage.
 *
 * @param {string} text
 */
export function parseCommand(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return { kind: "status" }

  const { parts, rest } = splitFirst(raw, 1)
  const head = parts[0] ?? ""
  const lower = head.toLowerCase()

  if (lower === "status") {
    if (rest) return error("status takes no arguments.")
    return { kind: "status" }
  }

  if (lower === "help") {
    if (rest) return error("help takes no arguments.")
    return { kind: "help" }
  }

  if (lower === "memory") {
    if (rest) return error("memory takes no arguments.")
    return { kind: "memory" }
  }

  if (lower === "reset") {
    const target = rest.trim()
    if (!target) return { kind: "reset", all: true }
    if (target.toLowerCase() === "all") {
      return /\s/.test(target) ? error("reset all takes no more arguments.") : { kind: "reset", all: true }
    }
    if (/^memory\b/i.test(target)) {
      return target.toLowerCase() === "memory"
        ? { kind: "reset", all: false, memory: true }
        : error("reset memory takes no more arguments.")
    }
    if (/\s/.test(target)) return error("reset takes one setting name or all.")
    const key = commandKey(target)
    if (!key) return error("Unknown setting to reset.", "reset")
    return { kind: "reset", all: false, key }
  }

  const key = commandKey(head)
  if (!key) return error("Unknown setting.", "help")

  if (INTEGER_KEYS.has(key)) {
    if (!rest || /\s/.test(rest)) return error(`Usage: ${usageFor(key)}`, key)
    return parseInteger(key, rest)
  }

  if (BOOLEAN_KEYS.has(key)) {
    if (!rest || /\s/.test(rest)) return error(`Usage: ${usageFor(key)}`, key)
    return parseBoolean(key, rest)
  }

  if (LIST_KEYS.has(key)) {
    const split = splitFirst(rest, 1)
    const action = split.parts[0] ?? ""
    const path = split.rest.trim()
    if (!action) return error(`Usage: ${usageFor(key)}`, key)
    if (!path) return error("Path must be absolute.", key)
    return parseList(key, action, path)
  }

  if (MODEL_KEYS.has(key)) {
    if (!rest || /\s/.test(rest)) return error(`Usage: ${usageFor(key)}`, key)
    const model = normalizeModelRef(rest)
    if (!model) {
      return error(`${LABELS[key]} must be provider/model with no spaces or control characters.`, key)
    }
    return { kind: "set", key, value: model }
  }

  return error("Unknown setting.", "help")
}

/**
 * The checks status card. A positive `maxChecks` shows `checks / cap`; `0`
 * (the default) is unlimited and shows the count alone. Only counts are shown
 * for project paths; no machine path, token or secret appears here.
 *
 * @param {{
 *   options: { enabled: boolean, mobileForms: boolean, afk: boolean, observerModel?: { providerID: string, id: string, variant?: string }, observerFallbackModel?: { providerID: string, id: string, variant?: string }, every: number, minMessages: number, maxChecks: number, maxTranscriptChars: number, projects: string[], exclude: string[] },
 *   overrides: Record<string, unknown>,
 *   checks: number,
 * }} input
 */
export function formatStatus(input) {
  const { options, overrides, checks } = input
  const keys = SETTING_KEYS.filter((key) => hasOwn(overrides, key))
  const mark = (key) => (hasOwn(overrides, key) ? " (override)" : "")
  const count = (value) => {
    const number = Array.isArray(value) ? value.length : 0
    return `${number} ${number === 1 ? "entry" : "entries"}`
  }
  const observer = formatModelRef(options.observerModel) || "same as session"
  const fallback = formatModelRef(options.observerFallbackModel) || "same as primary"
  return [
    "You should know settings",
    "",
    `enabled: ${options.enabled ? "on" : "off"}${mark("enabled")}`,
    options.maxChecks > 0 ? `checks: ${checks} / ${options.maxChecks}` : `checks: ${checks}`,
    `cadence: first at ${options.minMessages}, then every ${options.every} assistant messages`,
    `transcript: ${options.maxTranscriptChars} characters${mark("maxTranscriptChars")}`,
    `mobile forms: ${options.mobileForms ? "on" : "off"}${mark("mobileForms")}`,
    `afk: ${options.afk ? "on" : "off"}${mark("afk")}`,
    `observer model: ${observer}${mark("observerModel")}`,
    `observer fallback model: ${fallback}${mark("observerFallbackModel")}`,
    `projects allowlist: ${count(options.projects)}${mark("projects")}`,
    `exclude: ${count(options.exclude)}${mark("exclude")}`,
    `overrides: ${keys.length ? keys.map((key) => LABELS[key]).join(", ") : "none"}`,
    "",
    "Defaults come from opencode.json; /ysk reset falls back to them.",
  ].join("\n")
}

function staleDroppedCount(value, notes) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value))
  if (Array.isArray(value)) return value.length
  return notes.length
}

function staleNoteLine(entry) {
  let tag = "You should know"
  let line = ""
  if (typeof entry === "string") {
    line = entry.trim()
    const tagged = /^(you should know|heads up)\s*:\s*(.*)$/i.exec(line)
    if (tagged) {
      tag = /^heads/i.test(tagged[1]) ? "Heads up" : "You should know"
      line = tagged[2]
    }
  } else if (entry && typeof entry === "object") {
    tag = entry.tag === "Heads up" ? "Heads up" : "You should know"
    line = typeof entry.line === "string" ? entry.line : ""
  }
  // Show a short, single-line label only: collapse whitespace, strip any
  // absolute machine path down to its basename, and clip. A leading slash
  // after whitespace or a quote marks an absolute path; a slash inside a
  // relative path (`docs/how-it-works.md`) is kept intact.
  let text = String(line ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[A-Za-z]:\\(?:[^\s\\]+\\)*[^\s\\]*/g, (match) => match.split("\\").at(-1) ?? match)
    .replace(/(^|[\s"'(\[])(\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+)/g, (_match, prefix, path) =>
      `${prefix}${String(path ?? _match).split("/").at(-1) ?? _match}`,
    )
  if (!text) return ""
  const prefix = `${tag}: `
  const budget = 120
  if (prefix.length + [...text].length > budget) {
    text = `${[...text].slice(0, Math.max(0, budget - prefix.length - 1)).join("")}\u2026`
  }
  return `${prefix}${text}`
}

/**
 * Feedback memory counts. Learning is local and in-context only, so the
 * feedback lists show counts only, never their note examples or a project
 * path. `staleDropped` is the number of notes dropped as already resolved
 * by later messages; a missing or invalid value counts the retained list
 * (or 0). Dropped notes are the exception to counts-only: they are shown as
 * short `tag: line` entries so a drop is visible and recoverable from the
 * transcript, never silently swallowed.
 *
 * @param {{ useful?: string[], dismissed?: string[], known?: string[], seen?: string[], staleDropped?: number, staleDroppedNotes?: Array<{ line?: string, tag?: string } | string> }} input
 */
export function formatMemoryStatus(input) {
  const count = (value) => (Array.isArray(value) ? value.length : 0)
  const notes = (Array.isArray(input?.staleDroppedNotes) ? input.staleDroppedNotes : [])
    .map(staleNoteLine)
    .filter(Boolean)
    .slice(-10)
  const staleDropped = staleDroppedCount(input?.staleDropped, notes)
  return [
    "You should know memory",
    "",
    `useful: ${count(input?.useful)}`,
    `dismissed: ${count(input?.dismissed)}`,
    `known: ${count(input?.known)}`,
    `seen: ${count(input?.seen)}`,
    `stale dropped: ${staleDropped}`,
    ...(notes.length ? ["", "stale dropped notes:", ...notes.map((line) => `- ${line}`)] : []),
    "",
    "The useful and dismissed examples are sent in the observer prompt. Nothing is trained or uploaded.",
    "Use /ysk reset memory to clear useful, dismissed, the stale-dropped count and notes; known and seen are unchanged.",
  ].join("\n")
}

/**
 * The accepted command forms.
 */
export function formatHelp() {
  return [
    "You should know settings",
    "",
    "/ysk — show effective settings and checks used",
    "/ysk status — same as /ysk",
    "/ysk help — show this list",
    "/ysk memory — show useful, dismissed, known and seen counts, plus stale dropped notes",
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
    "/ysk reset [key|all]",
    "/ysk reset memory",
    "",
    "Every subcommand is also available directly as /ysk:<name> (for example /ysk:afk on, /ysk:status, /ysk:memory, /ysk:reset-memory).",
    "Changes are stored in plugin storage over opencode.json; reset falls back to the config.",
    "reset all clears settings overrides only; reset memory clears useful/dismissed learning and stale dropped notes.",
  ].join("\n")
}

function foldPath(value) {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase()
}

/**
 * Add, remove or replace one path in an effective list. `changed` is false when
 * the list would be identical, so the command does not write settings again.
 *
 * @param {string[]} current
 * @param {{ op: "add"|"remove"|"set", path: string }} action
 */
export function applyListChange(current, action) {
  const list = Array.isArray(current) ? current.slice() : []
  const folded = foldPath(action.path)
  const has = (item) => foldPath(item) === folded
  if (action.op === "add") {
    if (list.some(has)) return { list, changed: false }
    return { list: [...list, action.path], changed: true }
  }
  if (action.op === "remove") {
    const next = list.filter((item) => !has(item))
    return { list: next, changed: next.length !== list.length }
  }
  const changed = list.length !== 1 || !has(list[0])
  return { list: [action.path], changed }
}

/**
 * Text for a successful change. It reports counts and fallback values, never a
 * project path.
 *
 * @param {ReturnType<typeof parseCommand>} action
 * @param {{ options: Record<string, any>, overrides: Record<string, unknown> }} state
 */
export function formatChange(action, state) {
  const { options, overrides } = state
  if (action.kind === "set") {
    if (action.key === "observerModel" || action.key === "observerFallbackModel") {
      return `${LABELS[action.key]} set to ${formatModelRef(action.value)} (override).`
    }
    if (action.key === "enabled" || action.key === "mobileForms" || action.key === "afk") {
      return `${LABELS[action.key]} ${action.value ? "on" : "off"} (override).`
    }
    if (action.key === "maxChecks" && action.value === 0) {
      return "maxChecks set to unlimited (override)."
    }
    return `${LABELS[action.key]} set to ${action.value} (override).`
  }
  if (action.kind === "list") {
    const label = LABELS[action.key]
    const count = options[action.key].length
    const warning =
      action.key === "projects" && count === 0
        ? " The allowlist is empty, so every project is allowed."
        : ""
    const verb = action.op === "add" ? "Added to" : action.op === "remove" ? "Removed from" : "Set"
    return `${verb} the ${label}: ${count} ${count === 1 ? "entry" : "entries"} (override).${warning}`
  }
  if (action.kind === "reset") {
    if (action.memory) {
      return "Memory cleared: useful and dismissed are empty and stale dropped notes are cleared; known and seen are unchanged."
    }
    if (action.all) return "All overrides cleared; settings come from opencode.json."
    const key = action.key
    if (key === "observerModel") {
      return `${LABELS[key]} reset to config: ${formatModelRef(options.observerModel) || "same as session"}.`
    }
    if (key === "observerFallbackModel") {
      return `${LABELS[key]} reset to config: ${formatModelRef(options.observerFallbackModel) || "same as primary"}.`
    }
    if (key === "projects" || key === "exclude") {
      const count = options[key].length
      return `${LABELS[key]} reset to config: ${count} ${count === 1 ? "entry" : "entries"}.`
    }
    if (key === "enabled" || key === "mobileForms" || key === "afk") {
      return `${LABELS[key]} reset to config: ${options[key] ? "on" : "off"}.`
    }
    if (key === "maxChecks" && options.maxChecks === 0) {
      return "maxChecks reset to config: unlimited."
    }
    const suffix = key === "maxTranscriptChars" ? " characters" : ""
    return `${LABELS[key]} reset to config: ${options[key]}${suffix}.`
  }
  if (action.kind === "error") return `Refused: ${action.message}\n${action.usage}`
  return ""
}

/**
 * A concise single-line summary of a `/ysk` command outcome, safe for toast
 * descriptions and host synthetic-item summaries (never includes a project
 * path).
 *
 * @param {ReturnType<typeof parseCommand>} action
 * @param {string} body
 * @param {{
 *   options?: { enabled?: boolean, afk?: boolean, maxChecks?: number },
 *   checks?: number,
 *   memory?: { useful?: unknown[], dismissed?: unknown[], known?: unknown[], staleDropped?: number },
 * }} [meta]
 */
export function formatCommandSummary(action, body, meta = {}) {
  const firstLine =
    String(body ?? "")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? ""

  if (action?.kind === "status" && meta?.options) {
    const enabled = meta.options.enabled !== false ? "on" : "off"
    const afk = meta.options.afk === true ? "on" : "off"
    const checks =
      typeof meta.checks === "number" && Number.isFinite(meta.checks)
        ? Math.max(0, Math.round(meta.checks))
        : 0
    const checksText =
      typeof meta.options.maxChecks === "number" && meta.options.maxChecks > 0
        ? `${checks} / ${meta.options.maxChecks}`
        : String(checks)
    return `enabled ${enabled} \u00b7 afk ${afk} \u00b7 checks ${checksText}`
  }

  if (action?.kind === "memory" && meta?.memory) {
    const count = (value) => (Array.isArray(value) ? value.length : 0)
    const stale =
      typeof meta.memory.staleDropped === "number" && Number.isFinite(meta.memory.staleDropped)
        ? Math.max(0, Math.round(meta.memory.staleDropped))
        : 0
    return `memory: ${count(meta.memory.useful)} useful, ${count(meta.memory.dismissed)} dismissed, ${count(meta.memory.known)} known, ${stale} stale dropped`
  }

  if (action?.kind === "help") {
    return "Commands: /ysk, /ysk afk on|off, /ysk enabled on|off, /ysk memory, /ysk reset"
  }

  if (!firstLine) return ""
  const chars = [...firstLine]
  return chars.length <= 140 ? firstLine : `${chars.slice(0, 139).join("")}\u2026`
}

/**
 * The synthetic-message `description` passed to `ctx.session.synthetic`.
 * Hosts that render `description` in a toast or inbox banner show what
 * actually changed instead of only the plugin name.
 *
 * @param {ReturnType<typeof parseCommand>} action
 * @param {string} body
 * @param {Parameters<typeof formatCommandSummary>[2]} [meta]
 */
export function formatCommandDescription(action, body, meta = {}) {
  const summary = formatCommandSummary(action, body, meta)
  return summary ? `You should know: ${summary}` : "You should know"
}

/**
 * Severity/kind for a `/ysk` command confirmation notice shown by Desktop and
 * CLI/TUI clients.
 *
 * @param {ReturnType<typeof parseCommand>} action
 * @param {boolean} [failed]
 * @returns {"ok" | "error" | "info"}
 */
export function commandNoticeKind(action, failed = false) {
  if (failed || action?.kind === "error") return "error"
  if (action?.kind === "status" || action?.kind === "memory" || action?.kind === "help") {
    return "info"
  }
  return "ok"
}

/**
 * Whether a stored override is present. Used by tests and status callers.
 *
 * @param {Record<string, unknown>} overrides
 * @param {string} key
 */
export function hasOverride(overrides, key) {
  return hasOwn(overrides, key)
}
