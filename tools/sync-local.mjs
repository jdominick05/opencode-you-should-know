// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Local install sync.
 *
 *   node tools/sync-local.mjs [--dest <dir>] [--verify] [--self-test]
 *
 * The file set is read from package.json `files`, never a hand-written list.
 * `package.json` is always included and directory entries are expanded
 * recursively. Every package file is copied to the local OpenCode plugin
 * directory and verified by SHA-256. Every string `exports` target must exist
 * in the copied set. Destination files outside the package set are left alone:
 * the sync never prunes.
 *
 * `--verify` only compares source and destination (missing or different
 * files) and writes nothing. `--self-test` copies to a temporary destination,
 * proves copy and verify pass, deletes `tui.tsx` and proves `--verify` fails,
 * and proves a new package file is picked up automatically.
 *
 * Output is PASS/FAIL lines followed by exactly one RESULT line. Exit 0 pass,
 * 1 fail, 2 tool or configuration error.
 */

import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const DEFAULT_DEST = path.join(os.homedir(), ".config", "opencode", "you-should-know")
const HASH = "sha256"

class UsageError extends Error {}

function sha256(file) {
  return createHash(HASH).update(fs.readFileSync(file)).digest("hex")
}

/**
 * Normalize one package `files` entry or `exports` target to a package-relative
 * POSIX path. Absolute paths and parent escapes are rejected.
 */
function normalizePackagePath(value) {
  const raw = String(value).replace(/\\/g, "/")
  if (!raw) throw new Error("empty package path")
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw new Error(`package path must be relative: ${value}`)
  }
  const normalized = path.posix.normalize(raw.replace(/^\.\//, "")).replace(/\/$/, "")
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`package path escapes the package root: ${value}`)
  }
  return normalized
}

function sourcePath(root, rel) {
  return path.join(root, ...rel.split("/"))
}

function destinationPath(dest, rel) {
  return path.join(dest, ...rel.split("/"))
}

function walkDirectory(root, relDir, files) {
  const absolute = sourcePath(root, relDir)
  const entries = fs.readdirSync(absolute, { withFileTypes: true })
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`
    if (entry.isDirectory()) {
      walkDirectory(root, rel, files)
    } else if (entry.isFile()) {
      files.add(rel)
    } else if (entry.isSymbolicLink()) {
      const stat = fs.statSync(sourcePath(root, rel))
      if (stat.isFile()) files.add(rel)
      else if (stat.isDirectory()) walkDirectory(root, rel, files)
      else throw new Error(`unsupported package entry ${rel}`)
    } else {
      throw new Error(`unsupported package entry ${rel}`)
    }
  }
}

/**
 * Read package.json and expand its `files` list into a sorted package-relative
 * file set. `package.json` itself is always included.
 */
export function listPackageFiles(root = ROOT) {
  const packageFile = path.join(root, "package.json")
  let pkg
  try {
    pkg = JSON.parse(fs.readFileSync(packageFile, "utf8"))
  } catch {
    throw new Error("package.json could not be read")
  }

  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    throw new Error("package.json has no non-empty files list")
  }

  const files = new Set(["package.json"])
  for (const entry of pkg.files) {
    if (typeof entry !== "string") throw new Error("package.json files entries must be strings")
    const rel = normalizePackagePath(entry)
    let stat
    try {
      stat = fs.statSync(sourcePath(root, rel))
    } catch {
      throw new Error(`package files entry is missing: ${rel}`)
    }
    if (stat.isDirectory()) walkDirectory(root, rel, files)
    else if (stat.isFile()) files.add(rel)
    else throw new Error(`unsupported package entry ${rel}`)
  }

  return { pkg, files: [...files].sort((a, b) => a.localeCompare(b)) }
}

function collectExportsStrings(value, out) {
  if (typeof value === "string") {
    out.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) collectExportsStrings(item, out)
  } else if (value && typeof value === "object") {
    for (const key of Object.keys(value)) collectExportsStrings(value[key], out)
  }
  return out
}

/**
 * Check every string `exports` target against a set of package files.
 * Wildcard targets are refused rather than guessed.
 */
export function checkExports(pkg, fileSet) {
  const targets = []
  const errors = []

  for (const value of collectExportsStrings(pkg.exports, [])) {
    if (value.includes("*")) {
      errors.push(`exports target uses an unsupported wildcard: ${value}`)
      continue
    }

    let rel
    try {
      rel = normalizePackagePath(value)
    } catch {
      errors.push(`exports target is not a package path: ${value}`)
      continue
    }

    targets.push(rel)
    if (!fileSet.has(rel)) {
      errors.push(`exports target ${value} is not in the copied set`)
    }
  }

  return { targets: [...new Set(targets)], errors }
}

/**
 * Copy every package file to `dest`, verify each copy by SHA-256, and verify
 * every string `exports` target is in the copied set. Never deletes or prunes.
 */
export function copyPackage({ root = ROOT, dest = DEFAULT_DEST } = {}) {
  const { pkg, files } = listPackageFiles(root)
  const target = path.resolve(dest)
  const copied = []
  const errors = []

  for (const rel of files) {
    try {
      fs.mkdirSync(path.dirname(destinationPath(target, rel)), { recursive: true })
      fs.copyFileSync(sourcePath(root, rel), destinationPath(target, rel))
      if (sha256(sourcePath(root, rel)) !== sha256(destinationPath(target, rel))) {
        errors.push(`different after copy: ${rel}`)
      } else {
        copied.push(rel)
      }
    } catch (error) {
      errors.push(`could not copy ${rel}: ${error.message}`)
    }
  }

  const exportsCheck = checkExports(pkg, new Set(copied))
  errors.push(...exportsCheck.errors)

  return {
    ok: errors.length === 0,
    dest: target,
    files,
    copied,
    targets: exportsCheck.targets,
    errors,
  }
}

/**
 * Compare the package file set with `dest` by SHA-256. Writes nothing and
 * ignores extra destination files. Exports targets must be among the files
 * that exist and match.
 */
export function verifyPackage({ root = ROOT, dest = DEFAULT_DEST } = {}) {
  const { pkg, files } = listPackageFiles(root)
  const target = path.resolve(dest)
  const missing = []
  const different = []
  const matched = new Set()
  const errors = []

  for (const rel of files) {
    const source = sourcePath(root, rel)
    const copy = destinationPath(target, rel)
    if (!fs.existsSync(copy)) {
      missing.push(rel)
      continue
    }
    try {
      if (sha256(source) !== sha256(copy)) {
        different.push(rel)
        continue
      }
    } catch (error) {
      errors.push(`could not compare ${rel}: ${error.message}`)
      continue
    }
    matched.add(rel)
  }

  const exportsCheck = checkExports(pkg, matched)
  errors.push(...exportsCheck.errors)

  return {
    ok: missing.length === 0 && different.length === 0 && errors.length === 0,
    dest: target,
    files,
    matched: [...matched],
    targets: exportsCheck.targets,
    missing,
    different,
    errors,
  }
}

function printResult(result, { copied = false } = {}) {
  if (copied) {
    for (const rel of result.copied) console.log(`COPY ${rel}`)
    for (const error of result.errors) console.log(`FAIL ${error}`)
    if (result.ok) {
      console.log(`PASS copied ${result.copied.length} files`)
      console.log(`PASS exports ${result.targets.length} targets`)
      console.log("RESULT PASS")
    } else {
      console.log("RESULT FAIL")
    }
    return
  }

  for (const rel of result.missing) console.log(`FAIL missing ${rel}`)
  for (const rel of result.different) console.log(`FAIL different ${rel}`)
  for (const error of result.errors) console.log(`FAIL ${error}`)
  if (result.ok) {
    console.log(`PASS matched ${result.matched.length} files`)
    console.log(`PASS exports ${result.targets.length} targets`)
    console.log("RESULT PASS")
  } else {
    console.log("RESULT FAIL")
  }
}

/* -------------------------------------------------------------------------- */
/* Self-test                                                                  */
/* -------------------------------------------------------------------------- */

export function runSelfTest(write = console.log) {
  let tempRoot = null
  let failed = 0

  const check = (name, ok) => {
    if (ok) {
      write(`PASS self-test: ${name}`)
    } else {
      write(`FAIL self-test: ${name}`)
      failed += 1
    }
  }

  try {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-sync-"))
    const dest = path.join(tempRoot, "dest")
    const copy = copyPackage({ root: ROOT, dest })
    check("package file set includes tui.tsx", copy.files.includes("tui.tsx"))
    check(
      "package file set includes gui manifest and source",
      copy.files.includes("gui/plugin.toml") &&
        copy.files.includes("gui/init.ts") &&
        copy.files.includes("gui/model.ts"),
    )
    check(
      "gui manifest export is copied and verified",
      copy.ok &&
        copy.targets.includes("gui/plugin.toml") &&
        fs.existsSync(destinationPath(dest, "gui/plugin.toml")) &&
        fs.existsSync(destinationPath(dest, "gui/init.ts")),
    )
    check(
      "copy writes every package file",
      copy.ok && copy.copied.length === copy.files.length,
    )

    const clean = verifyPackage({ root: ROOT, dest })
    check(
      "verify passes after copy",
      clean.ok && clean.missing.length === 0 && clean.different.length === 0,
    )

    const keep = path.join(dest, "keep-me.txt")
    fs.writeFileSync(keep, "not part of the package\n")
    const recopy = copyPackage({ root: ROOT, dest })
    check("copy does not prune unrelated destination files", recopy.ok && fs.existsSync(keep))

    const required = copy.files.includes("tui.tsx") ? "tui.tsx" : copy.files[0]
    const requiredFile = destinationPath(dest, required)
    fs.rmSync(requiredFile)
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), "--verify", "--dest", dest],
      { encoding: "utf8", windowsHide: true },
    )
    const output = `${run.stdout || ""}${run.stderr || ""}`
    check(
      `deleting ${required} makes --verify fail`,
      run.status === 1 && output.includes("RESULT FAIL") && output.includes(required),
    )
    check("--verify writes nothing", !fs.existsSync(requiredFile))

    const restore = copyPackage({ root: ROOT, dest })
    check("copy restores the missing file", restore.ok && verifyPackage({ root: ROOT, dest }).ok)

    const fixtureRoot = path.join(tempRoot, "fixture")
    fs.mkdirSync(path.join(fixtureRoot, "nested", "deeper"), { recursive: true })
    fs.writeFileSync(
      path.join(fixtureRoot, "package.json"),
      `${JSON.stringify(
        {
          files: ["fresh-file-not-in-any-list.js", "nested"],
          exports: { ".": "./fresh-file-not-in-any-list.js" },
        },
        null,
        2,
      )}\n`,
    )
    fs.writeFileSync(
      path.join(fixtureRoot, "fresh-file-not-in-any-list.js"),
      "export const fresh = true\n",
    )
    fs.writeFileSync(path.join(fixtureRoot, "nested", "deeper", "note.txt"), "new file\n")

    const fixtureDest = path.join(tempRoot, "fixture-dest")
    const fixture = copyPackage({ root: fixtureRoot, dest: fixtureDest })
    check(
      "a new file in package files is picked up automatically",
      fixture.ok &&
        fixture.files.includes("fresh-file-not-in-any-list.js") &&
        fs.existsSync(path.join(fixtureDest, "fresh-file-not-in-any-list.js")),
    )
    check(
      "directory entries expand recursively",
      fixture.ok && fixture.files.includes("nested/deeper/note.txt"),
    )

    const badRoot = path.join(tempRoot, "bad-exports")
    fs.mkdirSync(badRoot, { recursive: true })
    fs.writeFileSync(
      path.join(badRoot, "package.json"),
      `${JSON.stringify({ files: ["package.json"], exports: { ".": "./absent.js" } }, null, 2)}\n`,
    )
    const bad = copyPackage({ root: badRoot, dest: path.join(tempRoot, "bad-dest") })
    check(
      "a missing exports target fails",
      !bad.ok && bad.errors.some((error) => error.includes("absent.js")),
    )
  } catch (error) {
    write(`FAIL self-test: ${error.message}`)
    failed += 1
  } finally {
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true })
  }

  if (failed === 0) {
    write("RESULT PASS")
    return true
  }
  write(`RESULT FAIL self-test: ${failed} checks failed`)
  return false
}

/* -------------------------------------------------------------------------- */
/* CLI                                                                        */
/* -------------------------------------------------------------------------- */

function parseArgs(argv) {
  const options = { dest: null, verify: false, selfTest: false, help: false }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--verify") {
      options.verify = true
    } else if (arg === "--self-test") {
      options.selfTest = true
    } else if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--dest" || arg.startsWith("--dest=")) {
      if (options.dest !== null) throw new UsageError("--dest may be given once")
      const value = arg === "--dest" ? argv[++index] : arg.slice("--dest=".length)
      if (value === undefined || value === "") {
        throw new UsageError("--dest requires a directory")
      }
      options.dest = value
    } else {
      throw new UsageError(`unknown option ${arg}`)
    }
  }

  if (options.selfTest && (options.verify || options.dest !== null)) {
    throw new UsageError("--self-test cannot be combined with --verify or --dest")
  }
  if (options.help && (options.verify || options.selfTest || options.dest !== null)) {
    throw new UsageError("--help cannot be combined with other options")
  }
  return options
}

function printUsage(write = console.log) {
  write("Usage: node tools/sync-local.mjs [--verify] [--dest <dir>] [--self-test]")
  write("")
  write("  --verify     compare source and destination; write nothing")
  write("  --dest DIR   destination directory")
  write("               (default: ~/.config/opencode/you-should-know;")
  write("                YSK_LOCAL_DIR overrides the default when --dest is absent)")
  write("  --self-test  copy and verify in a temporary destination")
  write("")
  write('The file set comes from package.json "files"; package.json is always')
  write("included and directory entries expand recursively. Every copied file is")
  write("checked by SHA-256 and every string exports target must be in the set.")
  write("The sync never prunes or deletes destination files.")
  write("")
  write("Output: PASS/FAIL lines, then RESULT PASS or RESULT FAIL.")
  write("Exit 0 pass, 1 fail, 2 tool or configuration error.")
}

function resolveDest(options) {
  if (options.dest !== null) return path.resolve(options.dest)
  const env = process.env.YSK_LOCAL_DIR
  if (env && env.trim()) return path.resolve(env)
  return DEFAULT_DEST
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
    try {
      process.exitCode = runSelfTest() ? 0 : 1
    } catch (error) {
      console.error(`ERROR ${error.message}`)
      process.exitCode = 2
    }
    return
  }

  try {
    const dest = resolveDest(options)
    if (options.verify) {
      const result = verifyPackage({ dest })
      printResult(result)
      process.exitCode = result.ok ? 0 : 1
      return
    }

    const result = copyPackage({ dest })
    printResult(result, { copied: true })
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    console.error(`ERROR ${error.message}`)
    process.exitCode = 2
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
