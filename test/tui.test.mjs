// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import { test } from "node:test"
import {
  TUI_ACTIONS,
  actionEffect,
  notePrompt,
  noteView,
  runAction,
  shouldToastCommand,
  statusKind,
  statusView,
} from "../tui-model.js"

const WATCHING = { enabled: true, eligible: true, failures: 0, skips: 0 }

const NOTE = {
  tag: "Heads up",
  line: "The only backup restore is known-failed and has never been verified.",
  explanation:
    "**Deletion runbook blocked**\nThe main agent refused to write the deletion runbook.\n\n- Treat Friday as blocked.\n- Verify a restore first.",
}

test("status mapping preserves the desktop priority", () => {
  assert.equal(statusKind(undefined, false), "connecting")
  assert.equal(statusKind({ ...WATCHING, note: NOTE }, false), "note")
  assert.equal(statusKind({ ...WATCHING, checking: true }), "checking")
  assert.equal(statusKind({ ...WATCHING, enabled: false }), "paused")
  assert.equal(statusKind({ ...WATCHING, eligible: false }), "out-of-scope")
  assert.equal(statusKind({ ...WATCHING, failures: 1 }), "check-failed")
  assert.equal(statusKind({ ...WATCHING, lastErrorAt: 20, lastSuccessAt: 10 }), "check-failed")
  assert.equal(
    statusKind({ ...WATCHING, skips: 1, skipReason: "no-context", lastSkipAt: 20 }),
    "waiting-for-context",
  )
  assert.equal(
    statusKind({ ...WATCHING, skips: 1, skipReason: "no-model", lastSkipAt: 20 }),
    "observer-unavailable",
  )
  assert.equal(statusKind({ ...WATCHING, afk: true }), "watching-afk")
  assert.equal(statusKind({ ...WATCHING, afk: true, enabled: false }), "paused")
  assert.equal(statusKind(WATCHING), "watching")
})

test("status view reuses the pill wording for every state", () => {
  assert.match(statusView({ ...WATCHING, checking: true }).label, /checking/)
  assert.match(statusView(undefined, false).label, /connecting/)
  assert.match(statusView({ ...WATCHING, enabled: false }).label, /paused/)
  assert.match(statusView({ ...WATCHING, eligible: false }).label, /out of scope/)
  assert.match(statusView({ ...WATCHING, failures: 1 }).label, /check failed/)
  assert.match(
    statusView({ ...WATCHING, skips: 1, skipReason: "no-context" }).label,
    /waiting for context/,
  )
  assert.match(
    statusView({ ...WATCHING, skips: 1, skipReason: "no-model" }).label,
    /observer unavailable/,
  )
  assert.equal(statusView({ ...WATCHING, afk: true }).label, "You should know \u00b7 watching \u00b7 AFK")
  assert.match(statusView(WATCHING).label, /watching/)
  const note = statusView({ ...WATCHING, note: NOTE })
  assert.equal(note.kind, "note")
  assert.match(note.label, /^Heads up · /)
  const cmd = { id: "cmd-1", summary: "afk on (override).", body: "afk on (override).", kind: "ok", at: 1000 }
  assert.equal(shouldToastCommand(cmd, "", 900, 1200), true)
  assert.equal(shouldToastCommand(cmd, "cmd-1", 900, 1200), false)
  assert.equal(shouldToastCommand(cmd, "", 50_000, 50_000), false)
})

test("note view exposes tag, title and the full explanation", () => {
  const view = noteView(NOTE)
  assert.equal(view.tag, "Heads up")
  assert.equal(view.title, "Deletion runbook blocked")
  assert.equal(view.line, NOTE.line)
  assert.match(view.explanation, /The main agent refused/)
  assert.match(view.explanation, /Treat Friday as blocked/)
  assert.match(view.explanation, /Verify a restore first/)
  assert.doesNotMatch(view.explanation, /^\*\*Deletion runbook blocked\*\*/)
})

test("note view exposes the basis line when basedOnAt is present", () => {
  const basedOnAt = Date.UTC(2026, 11, 11, 0, 30, 0)
  const view = noteView({ ...NOTE, basedOnAt })
  assert.equal(view.basis, "Based on the session up to 2026-12-11T00:30:00.000Z")
  // A note without the field (older server) has no basis line.
  assert.equal(noteView(NOTE).basis, "")
  assert.equal(noteView({ ...NOTE, basedOnAt: "soon" }).basis, "")
  assert.equal(noteView({ ...NOTE, basedOnAt: Number.NaN }).basis, "")
})

test("note view falls back to the line and handles a missing explanation", () => {
  const lineOnly = noteView({ tag: "You should know", line: "A result looks right but is not." })
  assert.equal(lineOnly.tag, "You should know")
  assert.equal(lineOnly.title, "A result looks right but is not.")
  assert.equal(lineOnly.explanation, "")

  const bare = noteView({ line: "", explanation: "" })
  assert.equal(bare.tag, "You should know")
  assert.equal(bare.title, "Pending note")
})

test("action effects keep the existing semantics and add known_useful", () => {
  assert.deepEqual(actionEffect("useful"), {
    action: "useful",
    deliver: true,
    ask: false,
    known: false,
    verdict: "useful",
  })
  assert.deepEqual(actionEffect("ask"), {
    action: "ask",
    deliver: true,
    ask: true,
    known: false,
    verdict: undefined,
  })
  assert.deepEqual(actionEffect("known"), {
    action: "known",
    deliver: false,
    ask: false,
    known: true,
    verdict: undefined,
  })
  assert.deepEqual(actionEffect("known_useful"), {
    action: "known_useful",
    deliver: false,
    ask: false,
    known: true,
    verdict: "known_useful",
  })
  assert.deepEqual(actionEffect("not_useful"), {
    action: "not_useful",
    deliver: false,
    ask: false,
    known: false,
    verdict: "not_useful",
  })
  assert.deepEqual(actionEffect("dismiss"), {
    action: "dismiss",
    deliver: false,
    ask: false,
    known: false,
    verdict: undefined,
  })
  assert.equal(actionEffect("unknown"), undefined)
  assert.deepEqual(
    TUI_ACTIONS.map((action) => action.id),
    ["useful", "ask", "known", "known_useful", "not_useful", "dismiss"],
  )
  const goodCatch = TUI_ACTIONS.find((action) => action.id === "known_useful")
  assert.equal(goodCatch.key, "g")
  assert.equal(goodCatch.label, "Known, good catch")
})

function recorder() {
  const calls = []
  return {
    calls,
    io: {
      async deliver(note, options) {
        calls.push({ type: "deliver", line: note.line, ask: options.ask })
      },
      async markKnown(note) {
        calls.push({ type: "known", line: note.line })
      },
      async clear(note, verdict) {
        calls.push({ type: "clear", line: note.line, verdict })
      },
    },
  }
}

test("runAction orders useful and ask delivery before the clear", async () => {
  for (const [action, ask] of [
    ["useful", false],
    ["ask", true],
  ]) {
    const { calls, io } = recorder()
    const result = await runAction(action, NOTE, io)
    assert.deepEqual(calls, [
      { type: "deliver", line: NOTE.line, ask },
      { type: "clear", line: NOTE.line, verdict: action === "useful" ? "useful" : undefined },
    ])
    assert.deepEqual(result.steps, ["delivered", action === "useful" ? "feedback:useful" : "cleared"])
  }
})

test("runAction records known before clearing without a verdict", async () => {
  const { calls, io } = recorder()
  const result = await runAction("known", NOTE, io)
  assert.deepEqual(calls, [
    { type: "known", line: NOTE.line },
    { type: "clear", line: NOTE.line, verdict: undefined },
  ])
  assert.deepEqual(result.steps, ["known", "cleared"])
})

test("runAction known_useful is one server composite: known plus useful, no delivery", async () => {
  const { calls, io } = recorder()
  const result = await runAction("known_useful", NOTE, io)
  // The mark-known step is folded into the server-side known_useful clear;
  // the client must not deliver and must not run a separate markKnown first
  // (that would clear the pending note and lose its tag before the clear).
  assert.deepEqual(calls, [{ type: "clear", line: NOTE.line, verdict: "known_useful" }])
  assert.deepEqual(result.steps, ["known", "feedback:useful"])
  assert.equal(result.effect.known, true)
  assert.equal(result.effect.deliver, false)
})

test("runAction records not-useful and dismisses neutrally", async () => {
  const negative = recorder()
  await runAction("not_useful", NOTE, negative.io)
  assert.deepEqual(negative.calls, [
    { type: "clear", line: NOTE.line, verdict: "not_useful" },
  ])

  const neutral = recorder()
  await runAction("dismiss", NOTE, neutral.io)
  assert.deepEqual(neutral.calls, [{ type: "clear", line: NOTE.line, verdict: undefined }])
})

test("runAction leaves the note pending when delivery or the clear fails", async () => {
  const failedDeliver = recorder()
  failedDeliver.io.deliver = async () => {
    throw new Error("delivery failed")
  }
  await assert.rejects(() => runAction("useful", NOTE, failedDeliver.io), /delivery failed/)
  assert.equal(failedDeliver.calls.length, 0)

  const failedClear = recorder()
  failedClear.io.clear = async () => {
    throw new Error("feedback failed")
  }
  await assert.rejects(() => runAction("useful", NOTE, failedClear.io), /feedback failed/)
  assert.deepEqual(failedClear.calls, [{ type: "deliver", line: NOTE.line, ask: false }])
})

test("runAction refuses missing notes and unknown actions", async () => {
  const { io } = recorder()
  await assert.rejects(() => runAction("dismiss", { line: "" }, io), /No note is pending/)
  await assert.rejects(() => runAction("nope", NOTE, io), /Unknown action/)
})

test("note prompt carries the tag, line, explanation and optional question", () => {
  const prompt = notePrompt(NOTE, "Is the restore verified?")
  assert.match(prompt, /The side observer left this note/)
  assert.match(prompt, /\*\*Heads up\*\* · /)
  assert.match(prompt, /Deletion runbook blocked/)
  assert.match(prompt, /Is the restore verified\?/)

  const withBasis = notePrompt({ ...NOTE, basedOnAt: Date.UTC(2026, 11, 11, 0, 30, 0) })
  assert.match(withBasis, /Based on the session up to 2026-12-11T00:30:00\.000Z/)
  assert.doesNotMatch(prompt, /Based on the session/)
})
