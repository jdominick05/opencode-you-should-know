// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Release docs check.
 *
 *   node tools/docs-check.mjs [--self-test]
 *
 * Reads the version from package.json and verifies the places that must name
 * it: the README npm badge cache-buster (`&v=<version>`), the
 * `Package version: \`<version>\`` line in HANDOFF.md, and — while the package
 * major is 0 — the exact README marker `Early access (pre-1.0)`.
 * Prints RESULT PASS or RESULT FAIL; exit 0 pass, 1 fail, 2 tool or
 * configuration error.
 *
 * `--self-test` runs clean, early-access and stale fixtures without touching
 * the network.
 */

import fs from "node:fs"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const BADGE_PREFIX = "https://img.shields.io/npm/v/"
const EARLY_ACCESS_MARKER = "Early access (pre-1.0)"

class UsageError extends Error {}

function readFile(file) {
  return fs.readFileSync(file, "utf8")
}

function packageMajor(version) {
  const match = /^(\d+)\./.exec(version)
  return match ? Number(match[1]) : Number.NaN
}

/**
 * Check one project tree.
 *
 * @param {{
 *   root?: string,
 *   readFile?: (file: string) => string,
 * }} [options]
 */
export function checkDocs(options = {}) {
  const root = options.root ?? ROOT
  const read = options.readFile ?? readFile
  const errors = []

  let version = ""
  let earlyAccessRequired = false
  try {
    const pkg = JSON.parse(read(path.join(root, "package.json")))
    version = typeof pkg?.version === "string" ? pkg.version : ""
    if (!version) errors.push("package.json has no version")
  } catch {
    errors.push("package.json could not be read")
  }

  if (version) {
    earlyAccessRequired = packageMajor(version) === 0
    let readme = ""
    try {
      readme = read(path.join(root, "README.md"))
    } catch {
      errors.push("README.md could not be read")
    }

    if (readme) {
      const badge = [...readme.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)]
        .map((match) => match[1])
        .find((url) => url.startsWith(BADGE_PREFIX))
      if (!badge) {
        errors.push("README npm badge is missing")
      } else {
        let actual = ""
        try {
          actual = new URL(badge).searchParams.get("v") ?? ""
        } catch {
          errors.push("README npm badge URL is invalid")
        }
        if (actual !== version) {
          errors.push(`README npm badge cache-buster is missing v=${version}`)
        }
      }
      if (earlyAccessRequired && !readme.includes(EARLY_ACCESS_MARKER)) {
        errors.push(`README early-access marker is missing: ${EARLY_ACCESS_MARKER}`)
      }
    }

    let handoff = ""
    try {
      handoff = read(path.join(root, "HANDOFF.md"))
    } catch {
      errors.push("HANDOFF.md could not be read")
    }
    if (handoff && !handoff.includes(`Package version: \`${version}\``)) {
      errors.push(`HANDOFF.md is missing Package version: \`${version}\``)
    }
  }

  return { ok: errors.length === 0, version, earlyAccessRequired, errors }
}

function printResult(result, write) {
  if (!result.version) {
    write("FAIL package version: could not determine it")
  }
  for (const error of result.errors) write(`FAIL ${error}`)
  if (result.ok) {
    write(`PASS README npm badge cache-buster v=${result.version}`)
    if (result.earlyAccessRequired) {
      write(`PASS README early-access marker ${EARLY_ACCESS_MARKER}`)
    }
    write(`PASS HANDOFF package version ${result.version}`)
    write("RESULT PASS")
  } else {
    write("RESULT FAIL")
  }
}

/**
 * No-network self-test with clean, early-access and stale fixtures.
 */
export function runSelfTest(write = console.log) {
  const version = "9.9.9"
  const earlyAccessVersion = "0.9.9"
  const badge = (value) =>
    `[![npm](${BADGE_PREFIX}opencode-you-should-know?label=npm&v=${value})](https://example.invalid)\n`
  const clean = {
    "package.json": JSON.stringify({ version }),
    "README.md": badge(version),
    "HANDOFF.md": `- Package version: \`${version}\`.\n`,
  }
  const earlyAccess = {
    "package.json": JSON.stringify({ version: earlyAccessVersion }),
    "README.md": `${badge(earlyAccessVersion)}\n## Early access (pre-1.0)\n\nPre-release software.\n`,
    "HANDOFF.md": `- Package version: \`${earlyAccessVersion}\`.\n`,
  }
  const staleBadge = {
    ...clean,
    "README.md": `[![npm](${BADGE_PREFIX}opencode-you-should-know?label=npm&v=9.9.8)](https://example.invalid)\n`,
  }
  const staleHandoff = {
    ...clean,
    "HANDOFF.md": "- Package version: `9.9.8`.\n",
  }
  const missingMarker = {
    ...earlyAccess,
    "README.md": badge(earlyAccessVersion),
  }

  const fixture = (files) => ({
    root: "fixture",
    readFile: (file) => files[path.basename(file)] ?? "",
  })

  const cases = [
    { name: "clean fixture passes", options: fixture(clean), ok: true, match: null },
    { name: "early-access fixture passes", options: fixture(earlyAccess), ok: true, match: null },
    {
      name: "stale badge fails",
      options: fixture(staleBadge),
      ok: false,
      match: "cache-buster",
    },
    {
      name: "stale HANDOFF version fails",
      options: fixture(staleHandoff),
      ok: false,
      match: "Package version",
    },
    {
      name: "missing early-access marker fails",
      options: fixture(missingMarker),
      ok: false,
      match: "early-access marker",
    },
  ]

  let failed = 0
  for (const testCase of cases) {
    const result = checkDocs(testCase.options)
    const matched = testCase.match === null || result.errors.some((error) => error.includes(testCase.match))
    if (result.ok === testCase.ok && matched) {
      write(`PASS self-test: ${testCase.name}`)
    } else {
      write(`FAIL self-test: ${testCase.name}`)
      failed += 1
    }
  }

  if (failed > 0) {
    write(`RESULT FAIL self-test: ${failed} of ${cases.length} cases failed`)
    return false
  }
  write("RESULT PASS")
  return true
}

function parseArgs(argv) {
  const options = { selfTest: false, help: false }
  for (const arg of argv) {
    if (arg === "--self-test") options.selfTest = true
    else if (arg === "--help" || arg === "-h") options.help = true
    else throw new UsageError(`unknown option ${arg}`)
  }
  if (options.selfTest && options.help) {
    throw new UsageError("--self-test cannot be combined with --help")
  }
  return options
}

function printUsage(write = console.log) {
  write("Usage: node tools/docs-check.mjs [--self-test]")
  write("")
  write("  --self-test  run the no-network clean, early-access and stale fixtures")
  write("")
  write("Checks the README npm badge cache-buster, the README early-access")
  write("marker while the package major is 0, and the HANDOFF package version.")
  write("Output: PASS/FAIL lines, then RESULT PASS or RESULT FAIL.")
  write("Exit 0 pass, 1 fail, 2 tool or configuration error.")
}

function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message)
      printUsage(console.error)
      process.exitCode = 2
      return
    }
    throw error
  }

  if (options.help) {
    printUsage()
    return
  }
  if (options.selfTest) {
    process.exitCode = runSelfTest() ? 0 : 1
    return
  }

  try {
    const result = checkDocs()
    printResult(result, console.log)
    process.exitCode = result.ok ? 0 : 1
  } catch {
    console.error("docs check could not run")
    process.exitCode = 2
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
