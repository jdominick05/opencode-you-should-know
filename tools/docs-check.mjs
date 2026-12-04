// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Release docs check.
 *
 *   node tools/docs-check.mjs [--self-test]
 *
 * Reads the version from package.json and verifies the README npm badge
 * cache-buster (`&v=<version>`). HANDOFF.md is local-only and git-ignored; when
 * present, its `Package version: \`<version>\`` line is checked too. A missing
 * handoff is skipped. Prints RESULT PASS or RESULT FAIL; exit 0 pass, 1 fail,
 * 2 tool or configuration error.
 *
 * `--self-test` runs clean, stale and missing-handoff fixtures without touching
 * the network.
 */

import fs from "node:fs"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const BADGE_PREFIX = "https://img.shields.io/npm/v/"

class UsageError extends Error {}

function readFile(file) {
  return fs.readFileSync(file, "utf8")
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
  try {
    const pkg = JSON.parse(read(path.join(root, "package.json")))
    version = typeof pkg?.version === "string" ? pkg.version : ""
    if (!version) errors.push("package.json has no version")
  } catch {
    errors.push("package.json could not be read")
  }

  if (version) {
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
    }

    let handoff = ""
    let handoffPresent = false
    let handoffError = false
    try {
      handoff = read(path.join(root, "HANDOFF.md"))
      handoffPresent = true
    } catch (error) {
      if (error?.code !== "ENOENT") {
        handoffError = true
        errors.push("HANDOFF.md could not be read")
      }
    }
    if (handoffPresent && !handoff.includes(`Package version: \`${version}\``)) {
      errors.push(`HANDOFF.md is missing Package version: \`${version}\``)
    }

    return { ok: errors.length === 0, version, errors, handoffPresent, handoffError }
  }

  return { ok: errors.length === 0, version, errors, handoffPresent: false, handoffError: false }
}

function printResult(result, write) {
  if (!result.version) {
    write("FAIL package version: could not determine it")
  }
  for (const error of result.errors) write(`FAIL ${error}`)
  if (result.ok) {
    write(`PASS README npm badge cache-buster v=${result.version}`)
    if (result.handoffPresent) {
      write(`PASS HANDOFF package version ${result.version}`)
    } else if (!result.handoffError) {
      write("SKIP HANDOFF (local-only, git-ignored)")
    }
    write("RESULT PASS")
  } else {
    write("RESULT FAIL")
  }
}

/**
 * No-network self-test with clean, stale and missing-handoff fixtures.
 */
export function runSelfTest(write = console.log) {
  const version = "9.9.9"
  const clean = {
    "package.json": JSON.stringify({ version }),
    "README.md": `[![npm](${BADGE_PREFIX}opencode-you-should-know?label=npm&v=${version})](https://example.invalid)\n`,
    "HANDOFF.md": `- Package version: \`${version}\`.\n`,
  }
  const staleBadge = {
    ...clean,
    "README.md": `[![npm](${BADGE_PREFIX}opencode-you-should-know?label=npm&v=9.9.8)](https://example.invalid)\n`,
  }
  const staleHandoff = {
    ...clean,
    "HANDOFF.md": "- Package version: `9.9.8`.\n",
  }
  const missingHandoff = {
    "package.json": clean["package.json"],
    "README.md": clean["README.md"],
  }

  const fixture = (files) => ({
    root: "fixture",
    readFile: (file) => {
      const name = path.basename(file)
      if (!Object.prototype.hasOwnProperty.call(files, name)) {
        const error = new Error("missing")
        error.code = "ENOENT"
        throw error
      }
      return files[name]
    },
  })

  const cases = [
    { name: "clean fixture passes", options: fixture(clean), ok: true, match: null, handoffPresent: true },
    {
      name: "stale badge fails",
      options: fixture(staleBadge),
      ok: false,
      match: "cache-buster",
      handoffPresent: true,
    },
    {
      name: "stale HANDOFF version fails",
      options: fixture(staleHandoff),
      ok: false,
      match: "Package version",
      handoffPresent: true,
    },
    {
      name: "missing local HANDOFF skips",
      options: fixture(missingHandoff),
      ok: true,
      match: null,
      handoffPresent: false,
    },
  ]

  let failed = 0
  for (const testCase of cases) {
    const result = checkDocs(testCase.options)
    const matched = testCase.match === null || result.errors.some((error) => error.includes(testCase.match))
    if (result.ok === testCase.ok && matched && result.handoffPresent === testCase.handoffPresent) {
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
  write("  --self-test  run the no-network clean and stale fixtures")
  write("")
  write("Checks the README npm badge cache-buster and the HANDOFF package version.")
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
