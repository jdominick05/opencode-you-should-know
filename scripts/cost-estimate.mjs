// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

const MODELS = [
  { name: "DeepSeek V4.1 Flash (opencode-go)", input: 0.15, output: 0.6 },
  { name: "MiniMax M4 (opencode-go)", input: 0.8, output: 3.1 },
  { name: "Premium model (frontier pricing)", input: 2, output: 10 },
  { name: "Local model", input: 0, output: 0 },
]

const DEFAULTS = {
  transcriptChars: 20000,
  promptChars: 3500,
  listChars: 2500,
  outputTokens: 300,
  checks: 10,
  charsPerToken: 4,
}

function number(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function parseArgs(argv) {
  const opts = { ...DEFAULTS, json: false, worst: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => argv[++i]
    if (arg === "--json") opts.json = true
    else if (arg === "--worst") opts.worst = true
    else if (arg === "--transcript") opts.transcriptChars = number(next(), opts.transcriptChars)
    else if (arg === "--prompt") opts.promptChars = number(next(), opts.promptChars)
    else if (arg === "--lists") opts.listChars = number(next(), opts.listChars)
    else if (arg === "--output") opts.outputTokens = number(next(), opts.outputTokens)
    else if (arg === "--checks") opts.checks = number(next(), opts.checks)
    else if (arg === "--chars-per-token") opts.charsPerToken = number(next(), opts.charsPerToken)
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/cost-estimate.mjs [--transcript N] [--prompt N] [--lists N] [--output N] [--checks N] [--json] [--worst]",
      )
      process.exit(0)
    }
  }
  // seen/known worst case plus the bounded useful/dismissed examples.
  if (opts.worst) opts.listChars = 12900
  return opts
}

function estimate(model, opts) {
  const inputChars = opts.transcriptChars + opts.promptChars + opts.listChars
  const inputTokens = Math.ceil(inputChars / opts.charsPerToken)
  const perCheck = (inputTokens / 1e6) * model.input + (opts.outputTokens / 1e6) * model.output
  return {
    model: model.name,
    inputPerMillion: model.input,
    outputPerMillion: model.output,
    inputTokens,
    outputTokens: opts.outputTokens,
    perCheck,
    perSession: perCheck * opts.checks,
  }
}

function money(value) {
  if (value === 0) return "$0"
  if (value < 0.01) return `$${value.toFixed(4)}`
  if (value < 1) return `$${value.toFixed(3)}`
  return `$${value.toFixed(2)}`
}

const opts = parseArgs(process.argv.slice(2))
const rows = MODELS.map((model) => estimate(model, opts))

if (opts.json) {
  console.log(JSON.stringify({ assumptions: opts, rows }, null, 2))
  process.exit(0)
}

console.log("You should know — cost estimate")
console.log(
  `Assumptions: ${opts.transcriptChars.toLocaleString()} transcript chars, ` +
    `${opts.promptChars.toLocaleString()} prompt chars, ` +
    `${opts.listChars.toLocaleString()} list chars, ` +
    `${opts.outputTokens} output tokens, ` +
    `${opts.checks} checks/session, ${opts.charsPerToken} chars/token.`,
)
console.log("")
console.log("| Model | Input $/M | Output $/M | Per check | Session (" + opts.checks + " checks) |")
console.log("|---|---:|---:|---:|---:|")
for (const row of rows) {
  console.log(
    `| ${row.model} | $${row.inputPerMillion.toFixed(2)} | $${row.outputPerMillion.toFixed(2)} | ${money(row.perCheck)} | ${money(row.perSession)} |`,
  )
}
console.log("")
console.log("Estimates, not bills. Provider pricing and reasoning/output billing can differ.")
