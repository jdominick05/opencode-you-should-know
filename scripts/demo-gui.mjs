// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Deterministic GUI manifest, compatibility docs and model demo. It does not
// open OpenCode Desktop: it proves the Psychoscript manifest/export packaging,
// the compatibility contract in the docs, and the pill/status/RPC/action model
// the desktop GUI half uses.

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import {
  GUI_ACTIONS,
  applyStatusFailure,
  applyStatusSuccess,
  clearNoteOnSuccess,
  decodeActionResponse,
  decodeStatusResponse,
  formatTime,
  guiPillInfo,
  guiPillView,
  noteAttachment,
  runGuiAction,
} from "../gui/model.ts"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8")
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

// 1. Manifest and package packaging.
const pkg = JSON.parse(read("package.json"))
const toml = read("gui/plugin.toml")
const manifest = Object.fromEntries(
  toml
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const index = line.indexOf("=")
      const key = line.slice(0, index).trim()
      const raw = line.slice(index + 1).trim()
      let value = raw
      if (raw.startsWith("[") && raw.endsWith("]")) {
        try {
          value = JSON.parse(raw)
        } catch {
          value = raw
        }
      } else if (raw.startsWith('"') && raw.endsWith('"')) {
        value = JSON.parse(raw)
      }
      return [key, value]
    }),
)

assert.equal(manifest.id, "you-should-know")
assert.equal(manifest.name, "You should know")
assert.equal(manifest.version, pkg.version)
assert.equal(manifest.contract, "1.22")
assert.equal(manifest.entry, "init.ts")
assert.deepEqual(manifest.capabilities, ["server-rpc"])
assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
assert.ok(Array.isArray(pkg.files) && pkg.files.includes("gui"))
assert.ok(!pkg.files.includes("gui.tsx"))
assert.ok(!pkg.files.includes("vite.config.ts"))
assert.ok(!pkg.files.includes("dist"))
assert.ok(!("build:gui" in pkg.scripts))
assert.ok(exists("gui/plugin.toml"))
assert.ok(exists("gui/init.ts"))
assert.ok(exists("gui/model.ts"))
assert.ok(!exists("gui.tsx"))
assert.ok(!exists("vite.config.ts"))
assert.ok(!exists("dist/gui-experimental.cjs"))
const init = read("gui/init.ts")
assert.doesNotMatch(init, /@opencode\/plugin\/gui/)
assert.doesNotMatch(init, /\bfrom\s+["']solid-js["']/)
assert.doesNotMatch(init, /\belectron\b/i)
assert.match(init, /plugin\.defineWindow/)
assert.match(init, /ctx\.AddComposerPill/)
assert.match(init, /Server\.RpcAsync/)
console.log("manifest: plugin.toml contract 1.22, version matches package.json, export -> gui/plugin.toml")

// 2. Compatibility docs: Desktop 2.6.4+ / contract 1.22, 0.18.0 release
// boundary, and 0.17.2 as the last legacy Electron GUI release.
const readme = read("README.md")
const troubleshooting = read("docs/troubleshooting.md")
const howItWorks = read("docs/how-it-works.md")
const configuration = read("docs/configuration.md")
for (const [name, text] of [
  ["README.md", readme],
  ["docs/troubleshooting.md", troubleshooting],
  ["docs/how-it-works.md", howItWorks],
  ["docs/configuration.md", configuration],
]) {
  assert.match(text, /2\.6\.4\+/, `${name} must name OpenCode Desktop 2.6.4+`)
  assert.match(text, /1\.22/, `${name} must name GUI contract 1.22`)
  assert.match(
    text,
    /opencode-you-should-know@0\.17\.2/,
    `${name} must name the legacy 0.17.2 pin`,
  )
  assert.match(text, /0\.18\.0/, `${name} must name the 0.18.0 release boundary`)
}
assert.match(readme, /last release with the legacy\s+Electron GUI/i)
assert.match(troubleshooting, /do not update[\s\S]*0\.18\.0/i)
console.log("compat docs: Desktop 2.6.4+ (contract 1.22), 0.18.0 boundary, 0.17.2 legacy pin")

// 3. Pill/status model and health semantics.
const BASE = {
  reachable: true,
  checking: false,
  enabled: true,
  eligible: true,
  outcome: { failures: 0, skips: 0 },
  note: undefined,
}
const NOTE = {
  tag: "Heads up",
  line: "The only backup restore is known-failed and has never been verified.",
  explanation: "**Deletion runbook blocked**\nVerify a restore first.",
  basedOnAt: Date.UTC(2026, 11, 11, 0, 30, 0),
}

const states = [
  ["note", { ...BASE, note: NOTE }],
  ["checking", { ...BASE, checking: true }],
  ["connecting", { ...BASE, reachable: false }],
  ["paused", { ...BASE, enabled: false }],
  ["out-of-scope", { ...BASE, eligible: false }],
  ["check-failed", { ...BASE, outcome: { failures: 1 } }],
  [
    "observer-unavailable",
    { ...BASE, outcome: { failures: 0, skips: 1, skipReason: "no-model" } },
  ],
  [
    "waiting-for-context",
    { ...BASE, outcome: { failures: 0, skips: 1, skipReason: "no-context" } },
  ],
  ["watching-afk", { ...BASE, afk: true }],
  ["watching", BASE],
]
for (const [expected, state] of states) {
  const info = guiPillInfo(state)
  const view = guiPillView(state)
  assert.equal(info.kind, expected)
  assert.deepEqual(Object.keys(view).sort(), ["icon", "label", "title", ...(view.tone ? ["tone"] : [])].sort())
  assert.equal(info.tone === "success", expected === "watching")
  console.log(`pill ${info.kind}: ${info.label} [icon=${info.icon}, tone=${info.tone ?? "none"}]`)
}

// 4. RPC response shape (`ServerResponse.json` carries `{ output }`).
const status = {
  checking: false,
  enabled: true,
  eligible: true,
  failures: 0,
  skips: 0,
  lastSuccessAt: 100,
  note: NOTE,
}
assert.deepEqual(
  decodeStatusResponse({ ok: true, status: 200, json: { output: status }, text: "" }),
  { ok: true, status },
)
assert.equal(decodeStatusResponse({ ok: false, status: 0, error: "offline" }).ok, false)
assert.equal(decodeStatusResponse({ ok: true, status: 200, json: {} }).ok, false)
assert.equal(
  decodeActionResponse({ ok: true, status: 200, json: { output: { ok: true } } }).ok,
  true,
)
assert.equal(decodeActionResponse({ ok: false, status: 500, error: "HTTP 500" }).ok, false)
console.log("rpc: unwraps ServerResponse.json.output and treats ok:false as failure")

// 5. Note attachment copy and action sequences.
const attachment = noteAttachment(NOTE, "you-should-know")
assert.equal(attachment.title, NOTE.line)
assert.equal(attachment.origin, "you-should-know")
assert.match(attachment.text, /^Heads up: /)
assert.match(attachment.text, /Deletion runbook blocked/)
assert.match(attachment.text, /Based on the session up to 2026-12-11T00:30:00\.000Z/)

for (const action of GUI_ACTIONS) {
  const calls = []
  const result = await runGuiAction(action.id, NOTE, {
    async attach(note) {
      calls.push(`attach(${note.line.slice(0, 12)}…) + focus`)
      return true
    },
    async markKnown(note) {
      calls.push(`markKnown(${note.line.slice(0, 12)}…)`)
    },
    async dismiss(note, verdict) {
      calls.push(`dismiss(${verdict ?? "no verdict"})`)
    },
  })
  console.log(`${action.label}: ${calls.join(" -> ")} [${result.steps.join(", ")}]`)
}
const attachFailed = []
await assert.rejects(
  () =>
    runGuiAction("useful", NOTE, {
      async attach() {
        attachFailed.push("attach")
        return false
      },
      async dismiss() {
        attachFailed.push("dismiss")
      },
    }),
  /Could not attach/,
)
assert.deepEqual(attachFailed, ["attach"])
console.log("attach failure: note stays pending, no RPC is called")

// 6. Poll failure and stale-response generation handling.
const state = {
  reachable: true,
  checking: true,
  enabled: true,
  eligible: true,
  outcome: { failures: 0, skips: 0 },
  note: NOTE,
  generation: 0,
}
const failed = applyStatusFailure()
assert.deepEqual(failed, { reachable: false, checking: false })
const cleared = clearNoteOnSuccess(state, NOTE.line)
assert.equal(cleared.note, undefined)
assert.equal(cleared.generation, 1)
const stale = applyStatusSuccess(
  { ...state, ...cleared },
  { ...status, note: NOTE },
  0,
)
assert.equal(stale.note, undefined, "stale status must not resurrect a cleared note")
const fresh = applyStatusSuccess({ ...state, ...cleared }, { ...status, note: NOTE }, 1)
assert.deepEqual(fresh.note, NOTE)
assert.equal(formatTime(undefined), "never")
console.log("polls: failure is unreachable/connecting; stale responses cannot resurrect a cleared note")

console.log("RESULT gui ok")
