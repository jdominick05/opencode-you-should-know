// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import {
  TAG_HEADS_UP,
  TAG_YOU_SHOULD_KNOW,
  formatNoteBasis,
  noteKey,
  pillFor,
} from "../lib.js"
import {
  GUI_ACTIONS,
  POLL_SECONDS,
  PRESENCE_SECONDS,
  RPC_ID,
  applyStatusFailure,
  applyStatusSuccess,
  clearNoteOnSuccess,
  decodeActionResponse,
  decodeStatusResponse,
  failedOutcome as guiFailedOutcome,
  formatNoteBasis as guiFormatNoteBasis,
  formatTime,
  guiActionEffect,
  guiPillInfo,
  guiPillView,
  noteAttachment,
  noteKey as guiNoteKey,
  normalizeCommandNotice,
  normalizeNote,
  normalizeOutcome,
  normalizeStatus,
  runGuiAction,
  sessionSignature,
  shouldToastCommand,
  skipOutcome as guiSkipOutcome,
  statusBadgeFor,
} from "../gui/model.ts"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const NOTE = {
  tag: TAG_HEADS_UP,
  line: "The only backup restore is known-failed and has never been verified.",
  explanation:
    "**Deletion runbook blocked**\nThe main agent refused to write the deletion runbook.\n\n- Verify a restore first.",
  basedOnAt: Date.UTC(2026, 11, 11, 0, 30, 0),
}

const WATCHING = {
  reachable: true,
  checking: false,
  enabled: true,
  eligible: true,
  outcome: { failures: 0, skips: 0 },
  note: undefined,
}

function stateWith(overrides = {}) {
  return { ...WATCHING, ...overrides }
}

test("the GUI manifest targets contract 1.22 and matches the package", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
  const toml = fs.readFileSync(path.join(ROOT, "gui", "plugin.toml"), "utf8")
  assert.match(toml, /^id = "you-should-know"$/m)
  assert.match(toml, /^name = "You should know"$/m)
  assert.match(toml, new RegExp(`^version = "${pkg.version}"$`, "m"))
  assert.match(toml, /^contract = "1\.22"$/m)
  assert.match(toml, /^entry = "init\.ts"$/m)
  assert.match(toml, /^capabilities = \["server-rpc"\]$/m)
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
  assert.ok(pkg.files.includes("gui"))
  assert.ok(!pkg.files.includes("gui.tsx"))
  assert.ok(!pkg.files.includes("vite.config.ts"))
  assert.ok(!("build:gui" in pkg.scripts))
})

test("pill states match the shared pill wording and keep the existing priority", () => {
  const cases = [
    {
      state: stateWith({ note: NOTE, checking: true, reachable: false, enabled: false, eligible: false, outcome: { failures: 1, skips: 1, skipReason: "no-model" } }),
      expected: "note",
    },
    {
      state: stateWith({ checking: true, reachable: false, enabled: false, eligible: false, outcome: { failures: 1, skips: 1, skipReason: "no-model" } }),
      expected: "checking",
    },
    { state: stateWith({ reachable: false, enabled: false, eligible: false }), expected: "connecting" },
    { state: stateWith({ enabled: false, eligible: false }), expected: "paused" },
    { state: stateWith({ eligible: false }), expected: "out-of-scope" },
    { state: stateWith({ outcome: { failures: 1, skips: 1, skipReason: "no-model" } }), expected: "check-failed" },
    { state: stateWith({ outcome: { failures: 0, skips: 1, skipReason: "no-context" } }), expected: "waiting-for-context" },
    { state: stateWith({ outcome: { failures: 0, skips: 1, skipReason: "no-model" } }), expected: "observer-unavailable" },
    { state: stateWith({ afk: true }), expected: "watching-afk" },
    { state: WATCHING, expected: "watching" },
  ]
  for (const { state, expected } of cases) {
    const info = guiPillInfo(state)
    assert.equal(info.kind, expected)
    const shared = pillFor(
      state.note,
      state.checking,
      state.enabled,
      state.reachable,
      state.eligible,
      guiFailedOutcome(state.outcome),
      guiSkipOutcome(state.outcome),
      state.afk === true,
    )
    assert.equal(info.label, shared.label)
    assert.equal(info.title, shared.title)
    const view = guiPillView(state)
    assert.equal(view.label, shared.label)
    assert.equal(view.title, shared.title)
    for (const key of Object.keys(view)) {
      assert.ok(["label", "icon", "tone", "title"].includes(key), key)
    }
  }
})

test("pill icons and tones show health without a false green watching state", () => {
  const watching = guiPillInfo(WATCHING)
  assert.equal(watching.icon, "circle-check")
  assert.equal(watching.tone, "success")

  const headsUp = guiPillInfo(stateWith({ note: NOTE }))
  assert.equal(headsUp.icon, "warning")
  assert.equal(headsUp.tone, "warning")
  const plainNote = guiPillInfo(stateWith({ note: { tag: TAG_YOU_SHOULD_KNOW, line: "Check the cache." } }))
  assert.equal(plainNote.icon, "info")
  assert.equal(plainNote.tone, undefined)

  const checking = guiPillInfo(stateWith({ checking: true }))
  assert.equal(checking.icon, "info")
  assert.equal(checking.tone, "accent")

  for (const [kind, state] of [
    ["note", stateWith({ note: NOTE })],
    ["checking", stateWith({ checking: true })],
    ["connecting", stateWith({ reachable: false })],
    ["paused", stateWith({ enabled: false })],
    ["out-of-scope", stateWith({ eligible: false })],
    ["check-failed", stateWith({ outcome: { failures: 1 } })],
    ["waiting-for-context", stateWith({ outcome: { failures: 0, skips: 1, skipReason: "no-context" } })],
    ["observer-unavailable", stateWith({ outcome: { failures: 0, skips: 1, skipReason: "no-model" } })],
  ]) {
    const info = guiPillInfo(state)
    assert.equal(info.kind, kind)
    assert.notEqual(info.tone, "success", kind)
  }

  const failed = guiPillInfo(stateWith({ outcome: { failures: 1, lastError: "timeout" } }))
  assert.equal(failed.icon, "warning")
  assert.equal(failed.tone, "warning")
  assert.equal(failed.failed, true)
  assert.match(failed.description, /last observer check failed/)

  const unavailable = guiPillInfo(stateWith({ outcome: { failures: 0, skips: 1, skipReason: "no-model" } }))
  assert.equal(unavailable.icon, "warning")
  assert.equal(unavailable.tone, "warning")
  assert.equal(unavailable.skip, true)

  const view = guiPillView(stateWith({ note: { tag: TAG_YOU_SHOULD_KNOW, line: "plain" } }))
  assert.deepEqual(Object.keys(view).sort(), ["icon", "label", "title"])
})

test("outcome parsing mirrors the old desktop GUI and failure outranks skip", () => {
  const outcome = normalizeOutcome({
    failures: 2.6,
    skips: -4,
    lastSuccessAt: 10,
    lastErrorAt: Number.NaN,
    lastError: "boom",
    lastSkipAt: Infinity,
    skipReason: "other",
  })
  assert.equal(outcome.failures, 3)
  assert.equal(outcome.skips, 0)
  assert.equal(outcome.lastSuccessAt, 10)
  assert.equal(outcome.lastErrorAt, undefined)
  assert.equal(outcome.lastError, "boom")
  assert.equal(outcome.lastSkipAt, undefined)
  assert.equal(outcome.skipReason, undefined)
  assert.equal(guiFailedOutcome(outcome), true)
  assert.equal(guiSkipOutcome(outcome), "")

  const skipped = normalizeOutcome({ failures: 0, skips: 1, skipReason: "no-context", lastSkipAt: 20 })
  assert.equal(guiSkipOutcome(skipped), "no-context")
  const unknownSkip = normalizeOutcome({ failures: 0, skips: 2, skipReason: "wat" })
  assert.equal(guiSkipOutcome(unknownSkip), "no-model")
  const failureBeatsSkip = normalizeOutcome({
    failures: 1,
    skips: 2,
    skipReason: "no-context",
    lastSuccessAt: 10,
    lastErrorAt: 20,
  })
  assert.equal(guiSkipOutcome(failureBeatsSkip), "")
  assert.equal(guiFailedOutcome(failureBeatsSkip), true)
  assert.equal(guiFailedOutcome(undefined), false)
})

test("status normalization keeps notes only with a non-empty line", () => {
  assert.deepEqual(normalizeNote(null), undefined)
  assert.deepEqual(normalizeNote({ line: "" }), undefined)
  assert.deepEqual(normalizeNote({ line: 5 }), undefined)
  assert.deepEqual(normalizeNote(NOTE), NOTE)

  const normalized = normalizeStatus({
    checking: true,
    enabled: false,
    eligible: true,
    failures: 1,
    skips: 0,
    note: NOTE,
  })
  assert.equal(normalized.checking, true)
  assert.equal(normalized.enabled, false)
  assert.equal(normalized.eligible, true)
  assert.deepEqual(normalized.note, NOTE)

  const defaults = normalizeStatus({})
  assert.equal(defaults.checking, false)
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.eligible, false)
  assert.equal(defaults.note, undefined)
  assert.deepEqual(defaults.outcome, { failures: 0, skips: 0 })
})

test("poll failure is unreachable/connecting and stale responses cannot resurrect a cleared note", () => {
  const state = {
    ...WATCHING,
    checking: true,
    note: NOTE,
    generation: 3,
  }
  const failed = applyStatusFailure()
  assert.deepEqual(failed, { reachable: false, checking: false })
  const afterFailure = { ...state, ...failed }
  assert.equal(guiPillInfo(afterFailure).kind, "note", "cached note stays visible while unreachable")
  assert.equal(guiPillInfo({ ...afterFailure, note: undefined }).kind, "connecting")

  const cleared = clearNoteOnSuccess(state, NOTE.line)
  assert.equal(cleared.generation, 4)
  assert.equal(cleared.note, undefined)
  const stale = applyStatusSuccess({ ...state, ...cleared }, { checking: false, enabled: true, eligible: true, failures: 0, skips: 0, note: NOTE }, 3)
  assert.equal(stale.note, undefined)
  const fresh = applyStatusSuccess({ ...state, ...cleared }, { checking: false, enabled: true, eligible: true, failures: 0, skips: 0, note: NOTE }, 4)
  assert.deepEqual(fresh.note, NOTE)

  const newer = { tag: TAG_YOU_SHOULD_KNOW, line: "A newer note arrived." }
  const keep = clearNoteOnSuccess({ ...state, note: newer }, NOTE.line)
  assert.equal(keep.generation, 4)
  assert.deepEqual(keep.note, newer)

  const signature = sessionSignature(state)
  assert.equal(sessionSignature({ ...state, generation: 99, busy: false }), signature)
  assert.notEqual(sessionSignature({ ...state, reachable: false }), signature)
  assert.notEqual(sessionSignature({ ...state, note: undefined }), signature)
  assert.notEqual(sessionSignature({ ...state, busy: true }), signature)
})

test("ServerResponse decoding unwraps output and keeps failure text", () => {
  const status = {
    checking: false,
    enabled: true,
    eligible: true,
    failures: 0,
    skips: 0,
  }
  assert.deepEqual(
    decodeStatusResponse({ ok: true, status: 200, json: { output: status }, text: "" }),
    { ok: true, status },
  )
  assert.deepEqual(
    decodeStatusResponse({ ok: true, status: 200, json: { data: { output: status } } }),
    { ok: true, status },
  )
  assert.deepEqual(
    decodeStatusResponse({ ok: true, status: 200, json: status }),
    { ok: true, status },
  )
  assert.equal(decodeStatusResponse({ ok: false, status: 0, error: "offline" }).ok, false)
  assert.equal(decodeStatusResponse({ ok: false, status: 503, error: "HTTP 503" }).error, "HTTP 503")
  assert.equal(decodeStatusResponse({ ok: false, status: 0, text: "  bad gateway  " }).error, "bad gateway")
  assert.equal(decodeStatusResponse({ ok: false, status: 404, text: "" }).error, "HTTP 404")
  assert.equal(decodeStatusResponse({ ok: true, status: 200, json: {} }).ok, false)
  assert.equal(decodeStatusResponse({ ok: true, status: 200, json: null }).ok, false)
  assert.equal(decodeStatusResponse(null).ok, false)

  assert.deepEqual(
    decodeActionResponse({ ok: true, status: 200, json: { output: { ok: true } } }),
    { ok: true },
  )
  assert.equal(decodeActionResponse({ ok: true, status: 200, json: { output: { ok: false } } }).ok, false)
  assert.equal(decodeActionResponse({ ok: false, status: 500, error: "storage failed" }).error, "storage failed")
})

test("note attachment carries the tag, line, explanation, basis and origin", () => {
  const attachment = noteAttachment(NOTE, "you-should-know")
  assert.equal(attachment.title, NOTE.line)
  assert.equal(attachment.origin, "you-should-know")
  assert.equal(
    attachment.text,
    [
      `Heads up: ${NOTE.line}`,
      NOTE.explanation,
      "Based on the session up to 2026-12-11T00:30:00.000Z",
    ].join("\n\n"),
  )
  const plain = noteAttachment({ tag: TAG_YOU_SHOULD_KNOW, line: "A plain note." })
  assert.equal(plain.title, "A plain note.")
  assert.equal(plain.text, "You should know: A plain note.")
  assert.equal(plain.origin, RPC_ID)
  assert.equal(noteAttachment({ line: "No tag." }).text, "You should know: No tag.")
  assert.equal(noteAttachment({ tag: TAG_HEADS_UP, line: "Check." }).text, "Heads up: Check.")

  assert.equal(guiNoteKey("  Same line.!? "), noteKey("  Same line.!? "))
  assert.equal(guiNoteKey("A  B\u2026"), noteKey("A  B\u2026"))
  for (const value of [undefined, 0, 1, Date.UTC(2026, 0, 1), "soon", Number.NaN, -5]) {
    assert.equal(guiFormatNoteBasis({ basedOnAt: value }), formatNoteBasis({ basedOnAt: value }))
  }
  assert.equal(formatTime(undefined), "never")
  assert.equal(formatTime(0), "never")
})

test("GUI actions keep the note semantics and include the existing good-catch action", () => {
  assert.deepEqual(
    GUI_ACTIONS.map((action) => action.id),
    ["useful", "ask", "known", "known_useful", "not_useful", "dismiss"],
  )
  assert.equal(GUI_ACTIONS.find((action) => action.id === "useful").label, "Useful")
  assert.equal(GUI_ACTIONS.find((action) => action.id === "ask").label, "Ask agent")
  assert.equal(GUI_ACTIONS.find((action) => action.id === "known").label, "Knew this")
  assert.equal(GUI_ACTIONS.find((action) => action.id === "known_useful").label, "Known, good catch")
  assert.equal(GUI_ACTIONS.find((action) => action.id === "not_useful").label, "Not useful")
  assert.equal(GUI_ACTIONS.find((action) => action.id === "dismiss").label, "Dismiss")
  assert.equal(POLL_SECONDS, 1.5)
  assert.equal(PRESENCE_SECONDS, 30)

  assert.deepEqual(guiActionEffect("useful"), {
    action: "useful",
    deliver: true,
    markKnown: false,
    verdict: "useful",
  })
  assert.deepEqual(guiActionEffect("ask"), {
    action: "ask",
    deliver: true,
    markKnown: false,
    verdict: undefined,
  })
  assert.deepEqual(guiActionEffect("known"), {
    action: "known",
    deliver: false,
    markKnown: true,
    verdict: undefined,
  })
  assert.deepEqual(guiActionEffect("known_useful"), {
    action: "known_useful",
    deliver: false,
    markKnown: false,
    verdict: "known_useful",
  })
  assert.deepEqual(guiActionEffect("not_useful"), {
    action: "not_useful",
    deliver: false,
    markKnown: false,
    verdict: "not_useful",
  })
  assert.deepEqual(guiActionEffect("dismiss"), {
    action: "dismiss",
    deliver: false,
    markKnown: false,
    verdict: undefined,
  })
  assert.equal(guiActionEffect("unknown"), undefined)
})

function recorder() {
  const calls = []
  return {
    calls,
    io: {
      async attach(note) {
        calls.push({ type: "attach", line: note.line })
        return true
      },
      async markKnown(note) {
        calls.push({ type: "known", line: note.line })
      },
      async dismiss(note, verdict) {
        calls.push({ type: "dismiss", line: note.line, verdict })
      },
    },
  }
}

test("runGuiAction orders attach/focus, markKnown and dismiss per action", async () => {
  const useful = recorder()
  const usefulResult = await runGuiAction("useful", NOTE, useful.io)
  assert.deepEqual(useful.calls, [
    { type: "attach", line: NOTE.line },
    { type: "dismiss", line: NOTE.line, verdict: "useful" },
  ])
  assert.deepEqual(usefulResult.steps, ["attached", "feedback:useful"])

  const ask = recorder()
  const askResult = await runGuiAction("ask", NOTE, ask.io)
  assert.deepEqual(ask.calls, [
    { type: "attach", line: NOTE.line },
    { type: "dismiss", line: NOTE.line, verdict: undefined },
  ])
  assert.deepEqual(askResult.steps, ["attached", "cleared"])

  const known = recorder()
  const knownResult = await runGuiAction("known", NOTE, known.io)
  assert.deepEqual(known.calls, [{ type: "known", line: NOTE.line }])
  assert.deepEqual(knownResult.steps, ["known", "cleared"])

  const knownUseful = recorder()
  const knownUsefulResult = await runGuiAction("known_useful", NOTE, knownUseful.io)
  assert.deepEqual(knownUseful.calls, [
    { type: "dismiss", line: NOTE.line, verdict: "known_useful" },
  ])
  assert.deepEqual(knownUsefulResult.steps, ["known", "feedback:useful"])

  const notUseful = recorder()
  const notUsefulResult = await runGuiAction("not_useful", NOTE, notUseful.io)
  assert.deepEqual(notUseful.calls, [
    { type: "dismiss", line: NOTE.line, verdict: "not_useful" },
  ])
  assert.deepEqual(notUsefulResult.steps, ["feedback:not_useful"])

  const dismiss = recorder()
  const dismissResult = await runGuiAction("dismiss", NOTE, dismiss.io)
  assert.deepEqual(dismiss.calls, [
    { type: "dismiss", line: NOTE.line, verdict: undefined },
  ])
  assert.deepEqual(dismissResult.steps, ["cleared"])
})

test("runGuiAction keeps the note pending when attach or an RPC fails", async () => {
  for (const value of [false, null, undefined]) {
    const { calls, io } = recorder()
    io.attach = async () => value
    await assert.rejects(() => runGuiAction("ask", NOTE, io), /Could not attach/)
    assert.deepEqual(calls, [])
  }

  const attachThrows = recorder()
  attachThrows.io.attach = async () => {
    throw new Error("attach failed")
  }
  await assert.rejects(() => runGuiAction("useful", NOTE, attachThrows.io), /attach failed/)
  assert.equal(attachThrows.calls.length, 0)

  const failedDismiss = recorder()
  failedDismiss.io.dismiss = async () => {
    throw new Error("RPC failed")
  }
  await assert.rejects(() => runGuiAction("useful", NOTE, failedDismiss.io), /RPC failed/)
  assert.deepEqual(failedDismiss.calls, [{ type: "attach", line: NOTE.line }])

  const failedKnown = recorder()
  failedKnown.io.markKnown = async () => {
    throw new Error("known failed")
  }
  await assert.rejects(() => runGuiAction("known", NOTE, failedKnown.io), /known failed/)

  const missing = recorder()
  await assert.rejects(() => runGuiAction("dismiss", { line: "" }, missing.io), /No note is pending/)
  await assert.rejects(() => runGuiAction("dismiss", NOTE, {}), /dismiss handler is required/)
  await assert.rejects(() => runGuiAction("nope", NOTE, missing.io), /Unknown action/)
})

test("AFK watching state and /ysk command notices drive pill, badge and toast visibility", () => {
  const afkInfo = guiPillInfo(stateWith({ afk: true }))
  assert.equal(afkInfo.kind, "watching-afk")
  assert.equal(afkInfo.label, "You should know \u00b7 watching \u00b7 AFK")
  assert.equal(afkInfo.icon, "warning")
  assert.equal(afkInfo.tone, "warning")
  assert.match(afkInfo.description, /AFK mode is on/)
  assert.deepEqual(statusBadgeFor(afkInfo), { text: "AFK", variant: "warning" })
  assert.deepEqual(statusBadgeFor(guiPillInfo(WATCHING)), { text: "Watching", variant: "success" })

  // Higher-priority states still outrank AFK watching.
  assert.equal(guiPillInfo(stateWith({ afk: true, enabled: false })).kind, "paused")
  assert.equal(guiPillInfo(stateWith({ afk: true, note: NOTE })).kind, "note")

  const cmd = normalizeCommandNotice({
    id: "cmd-100-1",
    summary: "afk on (override).",
    body: "afk on (override).",
    kind: "ok",
    at: 100_000,
  })
  assert.deepEqual(cmd, {
    id: "cmd-100-1",
    summary: "afk on (override).",
    body: "afk on (override).",
    kind: "ok",
    at: 100_000,
  })
  assert.equal(normalizeCommandNotice({ id: "", summary: "x", body: "x", kind: "ok", at: 1 }), undefined)
  assert.equal(shouldToastCommand(cmd, "", 99_000, 100_500), true)
  assert.equal(shouldToastCommand(cmd, "cmd-100-1", 99_000, 100_500), false)
  assert.equal(shouldToastCommand(cmd, "", 200_000, 200_500), false)
  assert.equal(shouldToastCommand(cmd, "", 105_000, 105_000), true)

  const sigOff = sessionSignature(stateWith({ afk: false }))
  const sigOn = sessionSignature(stateWith({ afk: true }))
  const sigCmd = sessionSignature(stateWith({ afk: true, lastCommand: cmd }))
  assert.notEqual(sigOff, sigOn)
  assert.notEqual(sigOn, sigCmd)

  // Both the note menu and the status menu must surface the latest `/ysk`
  // command output so `/ysk status`, `/ysk memory` and `/ysk help` stay
  // readable even while a note is pending.
  const initSource = fs.readFileSync(path.join(ROOT, "gui", "init.ts"), "utf8")
  assert.match(initSource, /renderCommandNoticeFrame\(state\.lastCommand,\s*"ysk-note"\)/)
  assert.match(initSource, /renderCommandNoticeFrame\(state\.lastCommand,\s*"ysk-status"\)/)
  assert.match(initSource, /ysk-note-afk-badge/)
})
