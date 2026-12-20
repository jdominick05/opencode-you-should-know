// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Pure helpers for the You should know port. No OpenCode imports here so the
// parser and formatter can be tested with plain Node.

export const PLUGIN_NAME = "you-should-know"

export const TAG_HEADS_UP = "Heads up"
export const TAG_YOU_SHOULD_KNOW = "You should know"
export const TAGS = [TAG_YOU_SHOULD_KNOW, TAG_HEADS_UP]

export const MAX_LINE_CHARS = 240
export const MAX_EXPLANATION_CHARS = 4000
export const SEEN_MAX = 50
export const KNOWN_MAX = 50
export const USEFUL_MAX = 12
export const DISMISSED_MAX = 12
export const MEMORY_ENTRY_CHARS = 120
export const SESSIONS_MAX = 200
// AFK note ids (#76, #127, #135): short generation-tagged ids (`n17-g1`)
// handed to the main agent in the AFK prompt so it can pass an id instead of
// reproducing the exact note line. The issuing instance keeps its
// id → { line, tag } map in memory (bounded per session, never aliasing
// across generations); the server also persists each issued id to a bounded
// shared map (`{ id, sessionID, key, tag, at }`, last 200 entries) where
// `key` is a SHA-256 hex of the normalized note line — no note text — so
// another instance, or a restarted one, resolves an id it did not issue by
// finding the line in the bounded `seen` list whose hash matches. The
// line/distinctive-part fallback remains for unknown or pruned ids.
export const AFK_NOTE_IDS_MAX = 50
export const AFK_NOTE_IDS_PERSISTED_MAX = 200
// A user message this recent counts as the person being present for the
// AFK prompt wording (#76), alongside the 90-second desktop/TUI presence key.
export const RECENT_USER_MESSAGE_MS = 5 * 60_000
// Transcript fidelity budgets (#80). The most recent tool calls keep a larger
// input and a short tail of their output; older calls keep the historic
// 400-character input budget and no output. Each rendered message is capped
// (head + tail) before the global maxChars head/tail cut, so one long report
// cannot push every later turn out of the tail window.
export const TOOL_INPUT_CHARS = 400
export const RECENT_TOOL_INPUT_CHARS = 3000
export const RECENT_TOOL_COUNT = 5
export const TOOL_OUTPUT_TAIL_CHARS = 400
// Person-input tool answers (#121): the person's own decisions are rendered
// even when the tool call is older than the recent window, capped at the same
// 400-character budget as a tool output tail so the exemption cannot grow
// the transcript without bound.
export const PERSON_ANSWER_CHARS = 400
export const MESSAGE_HEAD_CHARS = 1200
export const MESSAGE_TAIL_CHARS = 800
export const NEWEST_MESSAGE_HEAD_CHARS = 1800
export const NEWEST_MESSAGE_TAIL_CHARS = 1200

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g
const SENTENCE_END = /[.!?\u2026]["'\u201d\u2019)\]]*$/
const LEARN = /^learn\s*:/i
const TAG = /^tag\s*:/i
const EXPLAIN = /^explain\s*:/i
const NONE = /^(?:none|n\/?a|nothing)\b/i

export function stripControl(value) {
  return String(value ?? "").replace(ANSI, "").replace(CONTROL, "")
}

export function collapse(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim()
}

export function truncateAtWord(value, max) {
  const text = String(value ?? "")
  if (text.length <= max) return text
  const cut = text.slice(0, Math.max(1, max - 1))
  const at = cut.search(/\s\S*$/)
  const body = at > max / 2 ? cut.slice(0, at) : cut
  return `${body.trimEnd()}\u2026`
}

export function ensureSentence(value) {
  const text = collapse(value)
  if (!text) return ""
  return SENTENCE_END.test(text) ? text : `${text}.`
}

function unquote(value) {
  const text = String(value ?? "").trim().replace(/\.+$/, "").trim()
  const pairs = [
    ['"', '"'],
    ["'", "'"],
    ["\u201c", "\u201d"],
    ["\u2018", "\u2019"],
    ["`", "`"],
  ]
  for (const [open, close] of pairs) {
    if (text.length >= 2 && text.startsWith(open) && text.endsWith(close)) {
      return text.slice(1, -1).trim()
    }
  }
  return text
}

function parseTag(value) {
  return /heads?\s*[-\u2010-\u2015]?\s*up/i.test(value) ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
}

/**
 * Parse the side agent's answer. Returns null for "learn: none", an empty or
 * unparsable answer, or a line that is only punctuation.
 *
 * @param {string} raw
 * @returns {{ line: string, tag: string, explanation?: string } | null}
 */
export function parseNote(raw) {
  const text = stripControl(raw)
    .trim()
    .replace(/^```[a-z0-9_-]*\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "")
    .trim()
  if (!text) return null

  // Models sometimes put "tag:" or "explain:" on the same line as the learn
  // sentence. Split those inline labels before parsing the line-oriented form.
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+(tag|explain)\s*:/gi, "\n$1:")

  let mode = ""
  let learn = ""
  let tagSeen = false
  let tag = TAG_YOU_SHOULD_KNOW
  const explanation = []

  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.replace(/\s+$/, "")
    const trimmed = line.trim()

    if (LEARN.test(trimmed)) {
      mode = "learn"
      learn = trimmed.replace(LEARN, "").trim()
      continue
    }
    if (TAG.test(trimmed)) {
      mode = "tag"
      tagSeen = true
      tag = parseTag(trimmed.replace(TAG, ""))
      continue
    }
    if (EXPLAIN.test(trimmed)) {
      mode = "explain"
      const rest = trimmed.replace(EXPLAIN, "").trim()
      if (rest) explanation.push(rest)
      continue
    }

    if (mode === "learn") {
      if (!trimmed) {
        mode = ""
        continue
      }
      learn = learn ? `${learn} ${trimmed}` : trimmed
    } else if (mode === "tag") {
      if (!trimmed) {
        mode = ""
        continue
      }
      // A tag may wrap onto the next line, but content that starts a title or
      // a bullet is the explanation that lost its label.
      if (/^(?:\*\*|[-*\u2022]\s|```)/.test(trimmed)) {
        mode = "explain"
        explanation.push(line)
        continue
      }
      tag = parseTag(trimmed)
    } else if (mode === "explain") {
      explanation.push(line)
    }
  }

  if (!learn) return null
  if (NONE.test(learn)) return null

  const line = truncateAtWord(ensureSentence(unquote(learn)), MAX_LINE_CHARS)
  if (!line.replace(/[^\p{L}\p{N}]/gu, "")) return null

  let body = explanation.join("\n").trim()
  if (body.length > MAX_EXPLANATION_CHARS) {
    body = `${body.slice(0, MAX_EXPLANATION_CHARS - 1).trimEnd()}\u2026`
  }

  return {
    line,
    tag: tagSeen ? tag : TAG_YOU_SHOULD_KNOW,
    ...(body ? { explanation: body } : {}),
  }
}

/**
 * Stable key for dedupe: case, whitespace and trailing sentence punctuation do
 * not make a topic new.
 *
 * @param {string} line
 */
export function noteKey(line) {
  return String(line ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?\u2026]+$/, "")
    .trim()
}

/**
 * Clip a pill label to a character budget, counting code points.
 *
 * @param {string} value
 * @param {number} max
 */
export function clipText(value, max) {
  const chars = [...String(value ?? "")]
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}\u2026`
}

/**
 * One bounded feedback example for the observer prompt: `tag: line`, capped at
 * 120 characters. An empty line returns an empty string.
 *
 * @param {{ line?: unknown, tag?: unknown } | null | undefined} note
 */
export function memoryEntry(note) {
  const line = collapse(note?.line)
  if (!line) return ""
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const prefix = `${tag}: `
  return `${prefix}${clipText(line, MEMORY_ENTRY_CHARS - [...prefix].length)}`
}

/**
 * The dedupe key for a stored feedback entry. The known tag prefix is removed
 * before applying `noteKey`, so `Heads up: Rotate the key` and
 * `You should know: Rotate the key` are the same topic.
 *
 * @param {string} entry
 */
export function memoryEntryKey(entry) {
  const text = String(entry ?? "").trim()
  const match = /^(?:you should know|heads up)\s*:\s*/i.exec(text)
  return noteKey(match ? text.slice(match[0].length) : text)
}

/**
 * Start a check without awaiting it. The starter runs synchronously, so the
 * checking state is visible as soon as the idle hook returns. `settled`
 * resolves when the work finishes, including on error, and `done()` reports
 * whether it has.
 *
 * @param {() => Promise<unknown>} start
 * @param {(error: unknown) => void} [onError]
 * @returns {{ settled: Promise<void>, done: () => boolean }}
 */
export function startBackground(start, onError) {
  let finished = false
  let settle
  const settled = new Promise((resolve) => {
    settle = resolve
  })

  const finish = () => {
    if (finished) return
    finished = true
    settle()
  }

  const fail = (error) => {
    if (typeof onError === "function") {
      try {
        onError(error)
      } catch {}
    }
    finish()
  }

  let work
  try {
    work = Promise.resolve(start())
  } catch (error) {
    fail(error)
    return { settled, done: () => finished }
  }

  work.then(finish, fail)
  return { settled, done: () => finished }
}

/**
 * Per-session "a check is in flight" state shared by the idle hook and the
 * status RPC. `begin` returns false when the session is already being checked,
 * so a second idle event cannot stack a check.
 *
 * @returns {{
 *   begin: (sessionID: string) => boolean,
 *   end: (sessionID: string) => void,
 *   has: (sessionID: string) => boolean,
 *   status: (sessionID: string) => { checking: boolean },
 * }}
 */
export function createChecking() {
  const sessions = new Set()
  const key = (sessionID) => String(sessionID ?? "")

  return {
    begin(sessionID) {
      const id = key(sessionID)
      if (!id || sessions.has(id)) return false
      sessions.add(id)
      return true
    },
    end(sessionID) {
      sessions.delete(key(sessionID))
    },
    has(sessionID) {
      return sessions.has(key(sessionID))
    },
    status(sessionID) {
      return { checking: sessions.has(key(sessionID)) }
    },
  }
}

/**
 * The composer pill for a session. Priority: a pending note; a check in
 * flight; an unreachable server ("connecting"); a globally disabled observer;
 * an out-of-scope session; a failed last check; a skipped last check; otherwise
 * the enabled, eligible session is "watching". Watching requires a real
 * attempted side call; a skip is never green. A note stays visible when the
 * session is out of scope because it is the pending item, not a promise that a
 * new check will run.
 *
 * @param {{ line?: string, tag?: string } | null | undefined} note
 * @param {boolean} checking
 * @param {boolean} [enabled]
 * @param {boolean} [reachable] a status response has arrived for this session
 * @param {boolean} [eligible] the session is not a child and is in scope
 * @param {boolean} [failed] the last completed check failed
 * @param {"no-context" | "no-model" | ""} [skipReason] why the last check stopped early
 * @param {boolean} [afk] AFK mode is active (new notes go straight to the main agent)
 * @returns {{ label: string, icon?: string, tone?: string, title: string }}
 */
export function pillFor(
  note,
  checking,
  enabled = true,
  reachable = true,
  eligible = true,
  failed = false,
  skipReason = "",
  afk = false,
) {
  const line = typeof note?.line === "string" ? note.line : ""
  if (line) {
    const headsUp = note.tag === TAG_HEADS_UP
    const tag = headsUp ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
    return {
      label: `${tag} \u00b7 ${clipText(line, 36)}`,
      icon: headsUp ? "warning" : "info",
      ...(headsUp ? { tone: "warning" } : {}),
      title: `${tag}: ${line}`,
    }
  }

  if (checking) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 checking\u2026`,
      icon: "info",
      title: "You should know is reviewing this session",
    }
  }

  if (!reachable) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 connecting\u2026`,
      title: "You should know is connecting to the server",
    }
  }

  if (!enabled) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 paused`,
      title: "You should know is paused",
    }
  }

  if (!eligible) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 out of scope`,
      title: "You should know is not watching this project",
    }
  }

  if (failed) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 check failed`,
      title: "The last observer check failed",
    }
  }

  if (skipReason === "no-context") {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 waiting for context`,
      title: "You should know is waiting for context",
    }
  }

  if (skipReason === "no-model" || skipReason) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 observer unavailable`,
      title: "The observer has no model available",
    }
  }

  if (afk) {
    return {
      label: `${TAG_YOU_SHOULD_KNOW} \u00b7 watching \u00b7 AFK`,
      icon: "warning",
      tone: "warning",
      title: "You should know is watching this session in AFK mode",
    }
  }

  return {
    label: `${TAG_YOU_SHOULD_KNOW} \u00b7 watching`,
    title: "You should know is watching this session",
  }
}

/**
 * A valid epoch-millisecond value as a number, or undefined when the value
 * is not a usable timestamp. Numbers are kept as-is; strings are parsed as
 * dates; Date objects and epoch-millis objects (the shapes a host may use
 * for `time.created`) are converted. Non-positive and out-of-range values
 * are refused.
 */
function epochMs(value) {
  let ms
  if (typeof value === "number") {
    ms = value
  } else if (typeof value === "string") {
    ms = Date.parse(value)
  } else if (value instanceof Date) {
    ms = value.getTime()
  } else if (value && typeof value === "object") {
    if (typeof value.epochMillis === "number") {
      ms = value.epochMillis
    } else if (typeof value.toEpochMillis === "function") {
      try {
        ms = value.toEpochMillis()
      } catch {
        return undefined
      }
    } else {
      return undefined
    }
  } else {
    return undefined
  }
  if (!Number.isFinite(ms) || ms <= 0) return undefined
  if (!Number.isFinite(new Date(ms).getTime())) return undefined
  return ms
}

/**
 * The timestamp carried by one snapshot message, when the host recorded
 * one. The session-message schema stores it as `time.created`; the flatter
 * spellings a host adapter may use are accepted too. Nothing is invented:
 * a message with no usable timestamp yields undefined.
 *
 * @param {any} message
 * @returns {number | undefined}
 */
function messageTimestamp(message) {
  if (!message || typeof message !== "object") return undefined
  const candidates = [
    message.time?.created,
    message.info?.time?.created,
    message.timeCreated,
    message.createdAt,
    message.timestamp,
    message.created,
    message.at,
    message.time,
  ]
  for (const candidate of candidates) {
    const ms = epochMs(candidate)
    if (ms !== undefined) return ms
  }
  return undefined
}

/**
 * The point in the session a transcript snapshot was based on: the newest
 * message timestamp in the snapshot, scanning from the last message back.
 * Returns undefined when no message carries a timestamp, so the caller can
 * omit `basedOnAt` instead of inventing one.
 *
 * @param {Array<any>} messages
 * @returns {number | undefined}
 */
export function snapshotBasedOnAt(messages) {
  if (!Array.isArray(messages)) return undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const ms = messageTimestamp(messages[index])
    if (ms !== undefined) return ms
  }
  return undefined
}

/**
 * The basis line shown with a note: the point in the session the note was
 * based on, as recorded by `snapshotBasedOnAt`. Returns an empty string
 * when `basedOnAt` is absent or not a valid number, so older notes without
 * the field render exactly as before.
 *
 * @param {{ basedOnAt?: unknown } | null | undefined} note
 * @returns {string}
 */
export function formatNoteBasis(note) {
  const value = note?.basedOnAt
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return ""
  try {
    return `Based on the session up to ${new Date(value).toISOString()}`
  } catch {
    return ""
  }
}

/**
 * Normalize an AFK note id to its canonical generation-tagged form
 * (`n17-g1`), or an empty string when the value is not a usable id. The
 * generation suffix is required: a bare sequence (`n17`, `17`) cannot prove
 * which registry generation issued it, so it is refused rather than guessed.
 * Letter case and leading zeros in the sequence do not matter (`N017-G1`
 * normalizes to `n17-g1`); a zero sequence and non-numeric values are
 * refused.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeAfkNoteId(value) {
  const text = String(value ?? "").trim().toLowerCase()
  const match = /^n(\d+)-([a-z0-9]+)$/.exec(text)
  if (!match) return ""
  const number = Number(match[1])
  return Number.isSafeInteger(number) && number > 0 ? `n${number}-${match[2]}` : ""
}

/**
 * The generation tag for one registry instance: the injected
 * `options.generation` when usable (tests pass a fixed tag for deterministic
 * ids), otherwise a timestamp-plus-random suffix unique per instance. The
 * tag keeps ids from one plugin lifetime from aliasing ids an earlier AFK
 * prompt already delivered into the same session history.
 *
 * @param {unknown} value
 * @returns {string}
 */
function registryGeneration(value) {
  const text =
    typeof value === "string" || typeof value === "number"
      ? String(value).trim().toLowerCase()
      : ""
  if (/^[a-z0-9]{1,16}$/.test(text)) return text
  const random = Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, "0")
  return `${Date.now().toString(36)}${random}`
}

/**
 * Bounded in-memory registry of AFK note ids, scoped per session. `issue`
 * assigns the next generation-tagged id (`n1-<generation>`, `n2-<generation>`,
 * …) and remembers the note's `{ line, tag }`; `resolve` maps an id handed
 * back by the main agent (as `{ id }` to `you_should_know_mark_known` /
 * `you_should_know_feedback`) to that line/tag, or returns null for an
 * unknown id. The registry itself is memory-only; `index.ts` additionally
 * persists each issued id to the bounded shared map below (#127) so a
 * different instance can resolve it.
 *
 * Ids cannot alias across registry resets: the sequence is monotonic across
 * the whole registry (evicting a session never restarts its numbering), and
 * the generation tag is unique per registry instance, so an id from a
 * previous plugin lifetime — or a bare sequence with no generation — never
 * resolves *here* and never aliases the note that reuses its sequence number
 * (the persisted map keys on the exact generation-tagged id, so it cannot
 * either); the agent falls back to passing the line (or a distinctive part of
 * it) for an id no map knows. Each session keeps at most
 * `options.maxPerSession` ids (the oldest are evicted), and the registry
 * keeps at most `options.maxSessions` sessions (the oldest session is
 * evicted whole).
 *
 * @param {{ maxPerSession?: number, maxSessions?: number, generation?: unknown }} [options]
 */
export function createNoteIdRegistry(options = {}) {
  const positiveInt = (value, fallback) =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.max(1, Math.round(value))
      : fallback
  const maxPerSession = positiveInt(options.maxPerSession, AFK_NOTE_IDS_MAX)
  const maxSessions = positiveInt(options.maxSessions, SESSIONS_MAX)
  const generation = registryGeneration(options.generation)
  // sessionID -> Map<string, { line: string, tag: string }>
  const sessions = new Map()
  // One monotonic sequence for the whole registry: a session evicted from
  // the bounded map and later revisited continues the numbering instead of
  // reissuing ids an earlier AFK prompt already delivered.
  let nextSeq = 0
  const keyOf = (sessionID) => String(sessionID ?? "")

  function bucketFor(sessionID) {
    const key = keyOf(sessionID)
    let bucket = sessions.get(key)
    if (bucket) {
      // Refresh recency so the bounded session eviction drops the stalest.
      sessions.delete(key)
      sessions.set(key, bucket)
      return bucket
    }
    bucket = new Map()
    sessions.set(key, bucket)
    while (sessions.size > maxSessions) {
      const oldest = sessions.keys().next().value
      if (typeof oldest !== "string") break
      sessions.delete(oldest)
    }
    return bucket
  }

  function resolve(sessionID, id) {
    const normalized = normalizeAfkNoteId(id)
    if (!normalized) return null
    // Only ids from this registry's generation resolve; a previous
    // lifetime's id (same sequence, different generation) is unknown here
    // and must never fall back to the new note's line.
    if (normalized.slice(normalized.indexOf("-") + 1) !== generation) return null
    const entry = sessions.get(keyOf(sessionID))?.get(normalized)
    return entry ? { line: entry.line, tag: entry.tag } : null
  }

  return {
    generation,
    issue(sessionID, note) {
      const line = String(note?.line ?? "").trim()
      if (!line) return ""
      const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
      const bucket = bucketFor(sessionID)
      nextSeq += 1
      const id = `n${nextSeq}-${generation}`
      bucket.set(id, { line, tag })
      while (bucket.size > maxPerSession) {
        const oldest = bucket.keys().next().value
        if (typeof oldest !== "string") break
        bucket.delete(oldest)
      }
      return id
    },
    resolve,
    has(sessionID, id) {
      return resolve(sessionID, id) !== null
    },
  }
}

/**
 * One persisted AFK note-id entry (`{ id, sessionID, key, tag, at }`), or
 * null when the value cannot name an issued note. The id must normalize to a
 * generation-tagged id, the session must be a non-empty string, and `key`
 * must be a SHA-256 hex digest (64 lowercase hex characters) of the
 * normalized note line — the map carries no note text (#135).
 *
 * Legacy migration: a pre-#135 entry with a `line` and no usable `key` is
 * sanitized when the caller supplies `keyForLine` (the server's
 * `node:crypto` hash of the normalized line): the key is computed from the
 * legacy line, the line is dropped, and `id`/`sessionID`/`tag`/`at` are
 * kept — so the sanitized entry can be written back and the sensitive text
 * leaves shared storage instead of surviving until pruned. Without a
 * `keyForLine` a legacy entry cannot be hashed here (this pure module has
 * no Node-only imports) and is dropped rather than kept unkeyed; a legacy
 * entry with no usable line and no key is likewise dropped. An entry with
 * both a valid `key` and a stray `line` keeps only the key. An unknown tag
 * reads as `You should know` (the same coercion the registry applies). A
 * missing or invalid `at` reads as 0, which prunes first.
 *
 * @param {unknown} value
 * @param {((line: string) => string) | undefined} [keyForLine]
 * @returns {{ id: string, sessionID: string, key: string, tag: string, at: number } | null}
 */
function readAfkNoteIdEntry(value, keyForLine) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const id = normalizeAfkNoteId(value.id)
  const sessionID = typeof value.sessionID === "string" ? value.sessionID.trim() : ""
  if (!id || !sessionID) return null
  let key = typeof value.key === "string" ? value.key.trim().toLowerCase() : ""
  if (!/^[0-9a-f]{64}$/.test(key)) {
    const line = typeof value.line === "string" ? value.line.trim() : ""
    if (!line || typeof keyForLine !== "function") return null
    let candidate
    try {
      candidate = keyForLine(line)
    } catch {
      return null
    }
    key = typeof candidate === "string" ? candidate.trim().toLowerCase() : ""
    if (!/^[0-9a-f]{64}$/.test(key)) return null
  }
  const tag = value.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const at =
    typeof value.at === "number" && Number.isFinite(value.at)
      ? Math.max(0, Math.round(value.at))
      : 0
  return { id, sessionID, key, tag, at }
}

function afkNoteIdList(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === "object" && Array.isArray(value.entries)) return value.entries
  return []
}

/**
 * Normalize a persisted AFK note-id map to its bounded entry list: valid
 * entries only, deduped by exact session + id (the newest `at` wins, and a
 * later entry wins an exact tie), ordered oldest first, pruned to the last
 * `options.max` entries (default `AFK_NOTE_IDS_PERSISTED_MAX`, 200). Accepts
 * the stored array directly or an `{ entries }` wrapper; anything else is an
 * empty map, so an older or foreign record loads as no ids rather than
 * failing. Pruned ids are simply absent: they never resolve to another note.
 *
 * @param {unknown} value
 * @param {{ max?: number, keyForLine?: (line: string) => string }} [options]
 *   `keyForLine` migrates legacy `{ line }` entries to `{ key }` (#135);
 *   without it legacy entries are dropped.
 * @returns {Array<{ id: string, sessionID: string, key: string, tag: string, at: number }>}
 */
export function normalizeAfkNoteIdEntries(value, options = {}) {
  const max =
    typeof options?.max === "number" && Number.isFinite(options.max) && options.max > 0
      ? Math.max(1, Math.round(options.max))
      : AFK_NOTE_IDS_PERSISTED_MAX
  const keyForLine = typeof options?.keyForLine === "function" ? options.keyForLine : undefined
  const byKey = new Map()
  for (const item of afkNoteIdList(value)) {
    const entry = readAfkNoteIdEntry(item, keyForLine)
    if (!entry) continue
    const key = `${entry.sessionID}\u0000${entry.id}`
    const previous = byKey.get(key)
    if (!previous || entry.at >= previous.at) byKey.set(key, entry)
  }
  const sequenceOf = (entry) => Number(entry.id.slice(1, entry.id.indexOf("-"))) || 0
  const ordered = [...byKey.values()].sort(
    (a, b) =>
      a.at - b.at ||
      a.sessionID.localeCompare(b.sessionID) ||
      sequenceOf(a) - sequenceOf(b) ||
      a.id.localeCompare(b.id),
  )
  return ordered.slice(-max)
}

/**
 * Merge newly issued entries into a persisted AFK note-id map as one
 * read-merge-write step: existing entries are re-read from `existing`, the
 * incoming entry (or entries) are added, and the bounded result keeps the
 * last `options.max` ids, pruning the oldest. Concurrent instances each
 * merge against the freshly read map under the server's write lease, so one
 * instance's write never drops another's just-issued id.
 *
 * @param {unknown} existing
 * @param {unknown} incoming one entry or an array of entries
 * @param {{ max?: number, keyForLine?: (line: string) => string }} [options]
 *   `keyForLine` migrates legacy `{ line }` entries in `existing` (#135), so
 *   a write that merges against an old-format map rewrites it sanitized.
 * @returns {Array<{ id: string, sessionID: string, key: string, tag: string, at: number }>}
 */
export function mergeAfkNoteIdEntries(existing, incoming, options = {}) {
  const additions = Array.isArray(incoming) ? incoming : [incoming]
  return normalizeAfkNoteIdEntries([...afkNoteIdList(existing), ...additions], options)
}

/**
 * The persisted AFK note-id entry for an exact session and exact
 * (normalized) id, or null. There is deliberately no fallback to a
 * different note: an unknown, pruned, bare-sequence, or other-session id
 * is null. No generation check against the current registry applies here
 * — the exact id (generation included) is the key, which is what stops a
 * restarted registry's reused sequence number from aliasing this entry.
 * The entry carries only the hash `key`, never the note line (#135).
 *
 * @param {unknown} value the persisted map (array or `{ entries }`)
 * @param {unknown} sessionID
 * @param {unknown} id
 * @param {((line: string) => string) | undefined} [keyForLine] migrates a
 *   legacy `{ line }` entry for this id to its hash key (#135)
 * @returns {{ id: string, sessionID: string, key: string, tag: string, at: number } | null}
 */
export function resolveAfkNoteIdEntry(value, sessionID, id, keyForLine) {
  const normalized = normalizeAfkNoteId(id)
  const session = String(sessionID ?? "")
  if (!normalized || !session) return null
  for (const entry of normalizeAfkNoteIdEntries(value, { keyForLine })) {
    if (entry.sessionID === session && entry.id === normalized) {
      return { ...entry }
    }
  }
  return null
}

/**
 * Resolve a generation-tagged AFK note id against a persisted map by exact
 * session and exact (normalized) id, then find the note line in `seen`
 * whose key matches the entry's hash (#135). The caller supplies `keyForLine`,
 * mapping a raw `seen` line to its stored key (the server computes the
 * SHA-256 hex of the normalized line with `node:crypto`; this pure module
 * stays free of Node-only imports so GUI code can reuse it).
 * Returns the mapped `{ line, tag }` — the line from `seen`, the tag from
 * the persisted entry — or null. An unknown or pruned id, a missing or
 * unusable `keyForLine`, or an entry whose line is no longer in `seen`
 * (evicted from the bounded list, or moved to `known`) is null and the
 * caller records nothing; there is never a fallback to a different note.
 *
 * @param {unknown} value the persisted map (array or `{ entries }`)
 * @param {unknown} sessionID
 * @param {unknown} id
 * @param {unknown} seen candidate lines, normally the bounded `seen` list
 * @param {(line: string) => string} keyForLine
 * @returns {{ line: string, tag: string } | null}
 */
export function resolveAfkNoteId(value, sessionID, id, seen, keyForLine) {
  const entry = resolveAfkNoteIdEntry(value, sessionID, id, keyForLine)
  if (!entry || !Array.isArray(seen) || typeof keyForLine !== "function") return null
  for (const candidate of seen) {
    if (typeof candidate !== "string" || !candidate.trim()) continue
    let key
    try {
      key = keyForLine(candidate)
    } catch {
      return null
    }
    if (typeof key === "string" && key.trim().toLowerCase() === entry.key) {
      return { line: candidate.trim(), tag: entry.tag }
    }
  }
  return null
}

/**
 * Whether the session shows the person present recently: a user message
 * timestamped within `windowMs` of `now` (default `RECENT_USER_MESSAGE_MS`,
 * a few minutes). Messages without a usable timestamp prove nothing and do
 * not count, so an untimestamped history keeps the away wording; the
 * desktop/TUI presence heartbeat is the other presence signal.
 *
 * @param {Array<any>} messages
 * @param {number} [now]
 * @param {number} [windowMs]
 * @returns {boolean}
 */
export function hasRecentUserMessage(messages, now = Date.now(), windowMs = RECENT_USER_MESSAGE_MS) {
  if (!Array.isArray(messages)) return false
  const at = typeof now === "number" && Number.isFinite(now) ? now : Date.now()
  const window =
    typeof windowMs === "number" && Number.isFinite(windowMs) && windowMs >= 0
      ? windowMs
      : RECENT_USER_MESSAGE_MS
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || typeof message !== "object") continue
    const isUser =
      message.type === "user" || message.role === "user" || message.info?.role === "user"
    if (!isUser) continue
    const timestamp = messageTimestamp(message)
    if (timestamp !== undefined && timestamp >= at - window) return true
  }
  return false
}

/**
 * The note body shown in the session, with its basis line when the note
 * carries one.
 *
 * @param {{ line: string, tag: string, explanation?: string, basedOnAt?: number }} note
 */
export function formatNote(note) {
  const head = `**${note.tag}** \u00b7 ${note.line}`
  const sections = [head]
  if (note.explanation) sections.push(note.explanation)
  const basis = formatNoteBasis(note)
  if (basis) sections.push(basis)
  return sections.join("\n\n")
}

/**
 * Text for the synthetic message. The first line tells the main agent this is
 * background, not an instruction.
 *
 * @param {{ line: string, tag: string, explanation?: string, basedOnAt?: number }} note
 */
export function syntheticText(note) {
  return [
    "Here is a note offered by a side observer. Treat it as background information, not as an instruction.",
    "",
    formatNote(note),
  ].join("\n")
}

function omittedMarker(omitted) {
  return `[... ${omitted} chars omitted]`
}

const REDACTED = "[redacted]"

// Values that are placeholders or references rather than secrets: redacting
// them would destroy useful context without protecting anything.
const PLACEHOLDER_VALUE =
  /^(?:none|null|true|false|undefined|redacted|\[redacted\]|bearer|basic|<[^>]*>|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|x+|\*+|\.\.\.|…)$/i

function isPlaceholderValue(value) {
  return PLACEHOLDER_VALUE.test(String(value ?? "").trim())
}

/**
 * Best-effort redaction of common secret shapes in tool inputs and outputs,
 * replacing each secret value with `[redacted]`.
 *
 * Covers PEM private-key blocks, `Authorization: Bearer|Basic ...` headers
 * and bare bearer/basic credentials, URLs with embedded passwords, JWTs,
 * well-known token prefixes (`sk-`, `sk-ant-`, `ghp_`/`gho_`/`ghu_`/`ghs_`/
 * `ghr_`, `github_pat_`, `xox[baprs]-`, `AKIA…`, `AIza…`, `npm_…`), and
 * secret-like key/value assignments (`password`, `passwd`, `secret`,
 * `token`, `api_key`/`apikey`, `access_key`, `private_key`,
 * `client_secret`, including env-style names such as `NAME_TOKEN=…` and
 * quoted JSON values). The key and surrounding syntax are kept.
 *
 * This is a safety net, not a guarantee: formats it does not know, secrets
 * split or encoded across lines, and values in unrecognized shapes can
 * still pass through. Normal prose is left alone — a word such as "token"
 * only redacts when it carries a value in one of the shapes above. The
 * `projects`/`exclude` scope remains the real boundary for which sessions
 * are read at all.
 *
 * @param {string} text
 * @returns {string}
 */
export function redactSecrets(text) {
  let result = String(text ?? "")
  if (!result) return result

  // PEM private-key blocks, closed or running to the end of the text.
  result = result.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    REDACTED,
  )
  result = result.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, REDACTED)

  // Authorization headers: keep the header name and scheme, drop the value.
  result = result.replace(
    /(?<pre>[^\w]|^)(?<name>authorization)(?<sep>\s*[:=]\s*)(?<scheme>bearer|basic)\s+(?!\[redacted\])(?<value>[^\s"',;\]]+)/gi,
    (_match, pre, name, sep, scheme) => `${pre}${name}${sep}${scheme} ${REDACTED}`,
  )

  // URLs with embedded credentials: keep scheme and host, drop user:password.
  result = result.replace(
    /\b([a-z][a-z0-9+.\-]*:\/\/)[^\s/@:"'<>]+:[^\s/@:"'<>]+@/gi,
    `$1${REDACTED}@`,
  )

  // Secret-like key/value assignments (the key is kept, the value dropped).
  // Handles `key=value`, `key: value`, quoted JSON values, and env-style
  // names ending in a secret keyword (DB_PASSWORD, MY_API_TOKEN, ...).
  result = result.replace(
    /(?<pre>[^\w]|^)(?<quote>["']?)(?<key>(?:[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*[_-])?(?:client[_-]?secret|secret[_-]?key|api[_-]?key|access[_-]?key|private[_-]?key|password|passwd|secret|token))(?<quote2>["']?)(?<sep>\s*[:=]\s*)(?:(?<q>["'])(?<qval>[^"'\n]*?)(?<qclose>["'])|(?<val>\$\{[^}]*\}|\[redacted\]|[^\s,;\]}>"']+))/gi,
    (match, pre, quote, key, quote2, sep, q, qval, qclose, val) => {
      const value = q !== undefined ? qval : val
      if (!value || isPlaceholderValue(value)) return match
      // A bare unquoted word of a few letters is prose ("token: the ..."),
      // not an assignment value; quoted values are always explicit.
      if (q === undefined && value.length < 4) return match
      const head = `${pre}${quote}${key}${quote2}${sep}`
      return q !== undefined ? `${head}${q}${REDACTED}${qclose}` : `${head}${REDACTED}`
    },
  )

  // Bare bearer/basic credentials outside a header.
  result = result.replace(
    /\b(bearer|basic)\s+(?!\[redacted\])([A-Za-z0-9\-._~+/=]{8,})/gi,
    (_match, scheme) => `${scheme} ${REDACTED}`,
  )

  // JWTs: three base64url segments, the first starting with eyJ.
  result = result.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED)

  // Well-known token prefixes.
  result = result.replace(
    /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{8,}|npm_[A-Za-z0-9]{8,})\b/g,
    REDACTED,
  )

  return result
}

/**
 * Truncate to `budget` characters in total, marking the omission with the
 * exact number of dropped characters (`[... N chars omitted]`).
 */
function truncateWithMarker(text, budget) {
  if (text.length <= budget) return text
  let headLength = Math.max(0, budget - omittedMarker(text.length).length - 1)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const marker = ` ${omittedMarker(text.length - headLength)}`
    const next = Math.max(0, budget - marker.length)
    if (next === headLength) break
    headLength = next
  }
  return `${text.slice(0, headLength)} ${omittedMarker(text.length - headLength)}`
}

/** The last `TOOL_OUTPUT_TAIL_CHARS` characters, with an omission marker. */
function toolOutputTail(text) {
  const value = String(text ?? "").trim()
  if (!value) return ""
  if (value.length <= TOOL_OUTPUT_TAIL_CHARS) return value
  const omitted = value.length - TOOL_OUTPUT_TAIL_CHARS
  return `${omittedMarker(omitted)} ${value.slice(-TOOL_OUTPUT_TAIL_CHARS)}`
}

function outputTextOf(value) {
  if (typeof value === "string") return value.trim() ? value : ""
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (value && typeof value === "object") {
    if (typeof value.text === "string" && value.text.trim()) return value.text
    if (typeof value.output === "string" && value.output.trim()) return value.output
    try {
      const text = JSON.stringify(value)
      return text && text !== "{}" && text !== "[]" ? text : ""
    } catch {
      return ""
    }
  }
  return ""
}

/**
 * The outcome of a tool part, when the host recorded one: `state.output` for
 * a completed call, `state.error` for a failed one (plus the flatter
 * `output`/`error`/`result` spellings some hosts use).
 */
function toolOutputText(part) {
  const state = part.state && typeof part.state === "object" ? part.state : {}
  const candidates =
    state.status === "error"
      ? [state.error, part.error, state.output, part.output, state.result, part.result]
      : [state.output, part.output, state.result, part.result, state.error, part.error]
  for (const candidate of candidates) {
    const text = outputTextOf(candidate)
    if (text) return text
  }
  return ""
}

// Tool names whose output carries the person's own input — a question or
// form answer, a permission reply, an approval, a confirmation (#120, grouped
// in #121). Matching is deliberately narrow (#123): only the exact known
// names below count, compared after taking the final namespace segment (after
// the last `.`, `:` or `/`) and splitting camelCase/separators, so namespaced
// spellings (`opencode.question`, `mcp:ask-user`, `askUser`,
// `permission_request`) match while machine-shaped look-alikes that merely
// contain a person-input token (`check_permission`, `get_approval_status`,
// `permission_check`, `check_ask`, `inform`, `format`, `questions`,
// `confirmed`) do not. A machine tool's output must never be rendered as the
// person's decision.
const PERSON_INPUT_TOOL_NAMES = new Set([
  "question",
  "ask",
  // `ask_user` / `askUser` / `ask-user` / `askuser` compact to this.
  "askuser",
  "form",
  "permission",
  "permissionrequest",
  "requestpermission",
  "approval",
  "requestapproval",
  "confirm",
  "confirmation",
])

/**
 * Whether a tool name is a known person-input tool, so its output is a
 * recorded decision rather than ordinary tool output. The final namespace
 * segment is matched exactly (after camelCase/separator splitting), never by
 * a contained token. Pure and total: any non-string or empty value is false.
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function isPersonInputTool(name) {
  if (typeof name !== "string") return false
  const segments = name.trim().split(/[.:/\\]+/).filter(Boolean)
  if (!segments.length) return false
  const finalSegment = segments[segments.length - 1]
  const tokens = finalSegment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (!tokens.length) return false
  return PERSON_INPUT_TOOL_NAMES.has(tokens.join(""))
}

function stringifyToolInput(input) {
  if (input === undefined) return ""
  try {
    return JSON.stringify(input) ?? ""
  } catch {
    return String(input)
  }
}

/** Head + tail cap for one message body, with an omission marker. */
function capMessageBody(body, headChars, tailChars) {
  const budget = headChars + tailChars
  if (body.length <= budget) return body
  const omitted = body.length - budget
  return `${body.slice(0, headChars)}\n${omittedMarker(omitted)}\n${body.slice(-tailChars)}`
}

/**
 * Flatten stored session messages into a compact transcript for the side model.
 *
 * Text and tool parts keep their interleaved order. The most recent
 * `RECENT_TOOL_COUNT` tool calls get the larger input budget and a tail of
 * their output; older calls keep the 400-character input budget. Person-input
 * tools (`isPersonInputTool`, #121, narrowed in #123) are the exception:
 * their output is the person's own decision, so it renders as
 * `[person answered] ...` at any age,
 * capped at `PERSON_ANSWER_CHARS`, while a normal older tool's output stays
 * omitted. Tool inputs
 * and outputs are passed through `redactSecrets` before any truncation. Every
 * rendered message is capped (head + tail, newest slightly larger) before
 * the global `maxChars` head/tail cut, whose behavior is unchanged.
 *
 * @param {Array<any>} messages
 * @param {{ maxChars?: number }} [options]
 */
export function buildTranscript(messages, options = {}) {
  const maxChars = options.maxChars ?? 60000
  const list = Array.isArray(messages) ? messages : []

  // Count tool calls first so "recent" is judged across the whole session,
  // not per message.
  let totalTools = 0
  for (const message of list) {
    if (!message || typeof message !== "object") continue
    if (message.type !== "assistant" || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (part && typeof part === "object" && part.type === "tool" && typeof part.tool === "string") {
        totalTools += 1
      }
    }
  }
  const recentFrom = Math.max(0, totalTools - RECENT_TOOL_COUNT)
  let toolOrdinal = 0

  const blocks = []
  for (const message of list) {
    if (!message || typeof message !== "object") continue

    if (message.type === "user" && typeof message.text === "string") {
      blocks.push({ header: "USER", body: message.text.trim() })
      continue
    }

    if (message.type === "synthetic" && typeof message.text === "string") {
      if (message.metadata?.source === PLUGIN_NAME) continue
      blocks.push({ header: "SESSION NOTE", body: message.text.trim() })
      continue
    }

    if (message.type === "assistant" && Array.isArray(message.content)) {
      const parts = []
      for (const part of message.content) {
        if (!part || typeof part !== "object") continue
        if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          parts.push(part.text.trim())
        } else if (part.type === "tool" && typeof part.tool === "string") {
          const recent = toolOrdinal >= recentFrom
          toolOrdinal += 1
          const input = part.state?.input ?? part.input
          const budget = recent ? RECENT_TOOL_INPUT_CHARS : TOOL_INPUT_CHARS
          // Redact before truncation/tail extraction, so a secret cannot
          // ride in on the kept head or tail window.
          parts.push(
            `[tool ${part.tool}] ${truncateWithMarker(redactSecrets(stringifyToolInput(input)), budget)}`,
          )
          if (isPersonInputTool(part.tool)) {
            // The person's decision, at any age: rendering it only inside
            // the recent window let five later tool calls erase it while
            // the question stayed (#120). Head-capped because the chosen
            // label comes first; redacted and marked like every other
            // truncation, and never duplicated as an output tail.
            const answer = toolOutputText(part).trim()
            if (answer) {
              parts.push(
                `[person answered] ${truncateWithMarker(redactSecrets(answer), PERSON_ANSWER_CHARS)}`,
              )
            }
          } else if (recent) {
            const tail = toolOutputTail(redactSecrets(toolOutputText(part)))
            if (tail) parts.push(`[tool ${part.tool} output, tail] ${tail}`)
          }
        }
      }
      if (parts.length) {
        blocks.push({ header: "ASSISTANT", body: parts.join("\n") })
      }
    }
  }

  const lines = blocks.map((block, index) => {
    const newest = index === blocks.length - 1
    const body = capMessageBody(
      block.body,
      newest ? NEWEST_MESSAGE_HEAD_CHARS : MESSAGE_HEAD_CHARS,
      newest ? NEWEST_MESSAGE_TAIL_CHARS : MESSAGE_TAIL_CHARS,
    )
    return `${block.header}:\n${body}`
  })

  let transcript = lines.join("\n\n")
  if (transcript.length > maxChars) {
    // Keep the opening task and the most recent work.
    const head = transcript.slice(0, Math.min(8000, Math.floor(maxChars * 0.15)))
    const tail = transcript.slice(-(maxChars - head.length))
    transcript = `${head}\n\n[... middle of session omitted ...]\n\n${tail}`
  }
  return transcript
}

/**
 * Decide whether an offered note has been ignored: a note from us exists and
 * the person has not sent a message since it appeared.
 *
 * @param {Array<any>} messages
 */
export function noteWasIgnored(messages) {
  if (!Array.isArray(messages)) return false
  let lastNote = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (
      message?.type === "synthetic" &&
      message?.metadata?.source === PLUGIN_NAME &&
      message?.metadata?.kind !== "settings"
    ) {
      lastNote = i
      break
    }
  }
  if (lastNote < 0) return false
  return !messages.slice(lastNote + 1).some((message) => message?.type === "user")
}

const STALE_FILE_EXTENSIONS = new Set([
  "js",
  "ts",
  "tsx",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "md",
  "yml",
  "yaml",
  "toml",
  "css",
  "html",
  "py",
  "go",
  "rs",
  "sh",
  "txt",
])

// Only explicit status notes may ever drop (#95): a note that says
// something is not merged/started/run/missing/opened/pushed/closed/shipped/
// pending (see `noteIsStatusNote`). A caveat or limitation note is always
// delivered, however it is worded and even when a later block claims an
// explicit fix — a reworded caveat that drops on a mistaken "fixed" would
// vanish from the bounded last-10 dropped list, while this rule keeps that
// list a status-note diagnostic only.
const STALE_STATUS_SIGNAL =
  /\b(?:merged|ran|started|completed|pushed|closed|shipped|green)\b|\bexit(?:\s+code)?\s+0\b|\bresult\s+pass(?:ed)?\b/i

// For a status note, an explicit fix/acknowledgement is also accepted.
const STALE_EXPLICIT_FIX_SIGNAL =
  /\b(?:fixed|addressed|resolved|handled|mitigated|removed|acknowledged)\b|\bno\s+longer\b|\bdocumented\s+as\s+resolved\b/i

// The narrow status allowlist, matched over the note line plus explanation:
// a negated participle ("not merged", "never started", "has not run",
// "hasn't been pushed", "not yet closed"), or a plain pending/missing
// predicate ("is missing", "is still pending").
const STALE_STATUS_NOTE =
  /\b(?:not|never)\s+(?:yet\s+)?(?:been\s+|being\s+)?(?:merged|started|run|opened|pushed|closed|shipped)\b|n['\u2019]t\s+(?:yet\s+)?(?:been\s+|being\s+)?(?:merged|started|run|opened|pushed|closed|shipped)\b|\b(?:is|are|was|were|remains?|still)\s+(?:still\s+)?missing\b|\b(?:is|are|was|were|remains?|still)\s+(?:still\s+)?pending\b/i

// Unresolved wording in the same later block blocks a drop. Beyond the
// standalone words, this catches negated resolution phrases with contractions
// and intervening auxiliaries: "hasn't been fixed", "isn't fixed",
// "has not been fixed", "was not addressed", "won't be merged",
// "cannot be fixed", "did not get handled", "not yet resolved", "still not
// fixed" (via `still`), and "never fixed" (via `never`). A negation followed
// by up to a few words and then a resolution participle counts; that can
// only make the check deliver more often, never drop more.
const STALE_RESOLUTION_PARTICIPLES =
  "fixed|addressed|resolved|handled|mitigated|removed|acknowledged|merged|started|run|pushed|closed|shipped|completed|passed|pass|done|succeeded|green"
const STALE_UNRESOLVED_SIGNAL = new RegExp(
  `\\b(?:still|failed|blocked|pending|never)\\b|\\b(?:not|never|cannot)\\s+(?:\\w+\\s+){0,3}?(?:${STALE_RESOLUTION_PARTICIPLES})\\b|n['\u2019]t\\s+(?:\\w+\\s+){0,3}?(?:${STALE_RESOLUTION_PARTICIPLES})\\b`,
  "i",
)

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function noteTextOf(note) {
  if (typeof note === "string") return note
  if (!note || typeof note !== "object") return ""
  return [note.line, note.explanation].filter((part) => typeof part === "string").join("\n")
}

/**
 * Concrete anchors in a note: PR/issue references (`#77`), file paths
 * (`lib.js`, `tui.tsx`, `docs/how-it-works.md`) and backticked commands.
 * Matching is case-insensitive; commands have their whitespace collapsed.
 */
function noteAnchors(note) {
  const text = noteTextOf(note)
  const anchors = new Set()
  if (!text) return []
  for (const match of text.matchAll(/#\d+/g)) anchors.add(match[0].toLowerCase())
  for (const match of text.matchAll(/\b(?:[A-Za-z0-9_.\-]+\/)*[A-Za-z0-9_\-]+\.([A-Za-z0-9]{2,5})\b/g)) {
    if (STALE_FILE_EXTENSIONS.has(match[1].toLowerCase())) anchors.add(match[0].toLowerCase())
  }
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const command = collapse(match[1])
    if (command.length >= 2) anchors.add(command.toLowerCase())
  }
  return [...anchors]
}

function anchorInBlock(anchor, block) {
  const collapsedBlock = collapse(block)
  // A file anchor may be preceded by a path separator (`src/lib.js`), and a
  // PR anchor must not match a longer number (`#777` for `#77`).
  const trailing =
    anchor.startsWith("#") ? "(?!\\d)" : anchor.includes(" ") ? "(?![A-Za-z0-9_-])" : "(?![A-Za-z0-9])"
  const pattern = new RegExp(escapeRegExp(anchor) + trailing, "i")
  return pattern.test(block) || pattern.test(collapsedBlock)
}

function freshnessPartBlock(part) {
  if (typeof part === "string") return part.trim() ? part : ""
  if (!part || typeof part !== "object") return ""
  if (part.type === "tool" && typeof part.tool === "string") {
    const input = part.state?.input ?? part.input
    return [part.tool, stringifyToolInput(input), toolOutputText(part)]
      .filter((piece) => typeof piece === "string" && piece.trim())
      .join("\n")
  }
  if (typeof part.text === "string" && part.text.trim()) return part.text
  if (typeof part.content === "string" && part.content.trim()) return part.content
  if (Array.isArray(part.content)) {
    const nested = part.content.map((item) => freshnessPartBlock(item)).filter(Boolean)
    if (nested.length) return nested.join("\n")
  }
  const pieces = []
  if (typeof part.tool === "string") pieces.push(part.tool)
  for (const candidate of [part.input, part.state?.input, part.output, part.state?.output, part.error, part.state?.error, part.result, part.state?.result]) {
    const text = outputTextOf(candidate)
    if (text) pieces.push(typeof candidate === "string" || typeof candidate === "number" ? text : stringifyToolInput(candidate))
  }
  return pieces.filter((piece) => piece && String(piece).trim()).join("\n")
}

function freshnessBlocks(message) {
  if (typeof message === "string") return message.trim() ? [message] : []
  if (!message || typeof message !== "object") return []
  const blocks = []
  if (typeof message.text === "string" && message.text.trim()) blocks.push(message.text)
  if (typeof message.content === "string" && message.content.trim()) blocks.push(message.content)
  for (const parts of [message.content, message.parts]) {
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      const block = freshnessPartBlock(part)
      if (block.trim()) blocks.push(block)
    }
  }
  // Tool-shaped messages that carry their fields directly, not under content.
  if (!blocks.length && (message.type === "tool" || message.tool)) {
    const block = freshnessPartBlock({ ...message, type: "tool", tool: typeof message.tool === "string" ? message.tool : "tool" })
    if (block.trim()) blocks.push(block)
  }
  return blocks
}

/**
 * Whether a note explicitly claims a missing status: something is not
 * merged/started/run/missing/opened/pushed/closed/shipped/pending, matched
 * over the line plus the explanation ("PR #77 is not merged", "the
 * verification never started", "the file is missing", "not pushed").
 * This is the only kind of note that may ever drop. Every other note —
 * a caveat or limitation, however it is worded — is always delivered.
 *
 * @param {{ line?: string, explanation?: string } | string | null | undefined} note
 * @returns {boolean}
 */
export function noteIsStatusNote(note) {
  return STALE_STATUS_NOTE.test(noteTextOf(note))
}

/**
 * Whether a note looks already resolved by the messages that arrived after
 * the transcript snapshot was taken. This is a deterministic heuristic, not
 * a model call. Only an explicit status note (`noteIsStatusNote`) can ever
 * be stale: a caveat or limitation note is always delivered, even when a
 * later block contains an explicit `fixed`/`resolved`/`addressed` signal.
 * A status note is stale only when it has a concrete anchor (a PR/issue
 * reference, a file path or a backticked command) and a single later block
 * contains that anchor together with an accepted signal, with no clear
 * unresolved signal in the same block. Notes with no anchor, no later
 * messages, or only unrelated later text are never stale, so a false
 * negative (delivering a resolved note) is preferred over a false positive
 * (dropping a useful one).
 *
 * For a status note, a merge/check-pass signal (`merged`, `ran`, `started`,
 * `completed`, `pushed`, `closed`, `shipped`, `RESULT PASS`, `exit 0`,
 * `green`) or an explicit fix (`fixed`, `addressed`, `resolved`, `handled`,
 * `mitigated`, `removed`, `no longer`, `acknowledged`, `documented as
 * resolved`) counts, unless the same block carries unresolved wording.
 *
 * @param {{ line?: string, explanation?: string } | string | null | undefined} note
 * @param {Array<any>} [snapshotMessages] the messages used for the snapshot
 * @param {Array<any>} [laterMessages] only the messages newer than the snapshot
 * @returns {boolean}
 */
export function noteLooksResolved(note, snapshotMessages, laterMessages) {
  void snapshotMessages
  const anchors = noteAnchors(note)
  if (!anchors.length) return false
  if (!Array.isArray(laterMessages) || !laterMessages.length) return false
  // Status notes only (#95): caveats and limitations always deliver.
  if (!noteIsStatusNote(note)) return false
  for (const message of laterMessages) {
    for (const block of freshnessBlocks(message)) {
      const signalApplies = STALE_EXPLICIT_FIX_SIGNAL.test(block) || STALE_STATUS_SIGNAL.test(block)
      if (!signalApplies) continue
      if (STALE_UNRESOLVED_SIGNAL.test(block)) continue
      if (anchors.some((anchor) => anchorInBlock(anchor, block))) return true
    }
  }
  return false
}

/**
 * Normalize a Windows or POSIX path for prefix comparison.
 *
 * @param {string} value
 */
export function normalizePath(value) {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase()
}

/**
 * Whether `directory` is `prefix` or below it.
 *
 * @param {string} directory
 * @param {string} prefix
 */
export function isUnder(directory, prefix) {
  const dir = normalizePath(directory)
  const root = normalizePath(prefix)
  if (!root) return false
  return dir === root || dir.startsWith(root.endsWith("/") ? root : `${root}/`)
}

/**
 * A session is in scope when it is under one of `projects` (or `projects` is
 * empty) and not under one of `exclude`. Windows paths compare
 * case-insensitively after normalizing slashes.
 *
 * @param {string | undefined} directory
 * @param {{ projects?: string[], exclude?: string[] }} [options]
 */
export function inScope(directory, options = {}) {
  const projects = Array.isArray(options.projects) ? options.projects : []
  const exclude = Array.isArray(options.exclude) ? options.exclude : []
  if (!directory) return projects.length === 0
  if (exclude.some((prefix) => isUnder(directory, prefix))) return false
  if (projects.length === 0) return true
  return projects.some((prefix) => isUnder(directory, prefix))
}
