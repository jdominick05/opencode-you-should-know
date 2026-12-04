// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import { formatNote, inScope, parseNote, syntheticText } from "../lib.js"

const proposal = [
  "learn: The scope check runs before the transcript is read, so an out-of-scope session cannot spend tokens.",
  "tag: Heads up",
  "explain:",
  "**Scope is checked before the transcript**",
  "- The session directory is compared with the allowlist first.",
  "- An out-of-scope session never reaches the side model.",
].join("\n")

const note = parseNote(proposal)
assert.ok(note, "the sample proposal should parse")
assert.equal(note.tag, "Heads up")

const formatted = formatNote(note)
const synthetic = syntheticText(note)
assert.match(formatted, /^\*\*Heads up\*\* \u00b7 /)
assert.match(synthetic, /Treat it as background information, not as an instruction/)

const allowed = { projects: ["/work/app"], exclude: [] }
assert.equal(inScope("/work/app/src", allowed), true)
assert.equal(inScope("/work/other", allowed), false)
assert.equal(inScope("/work/other", { projects: [], exclude: [] }), true)

console.log(`tag=${note.tag}`)
console.log(`line=${note.line}`)
console.log(`scope=app:${inScope("/work/app/src", allowed)} other:${inScope("/work/other", allowed)}`)
console.log("RESULT demo ok")
