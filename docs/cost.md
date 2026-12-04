# What it costs

The observer makes one extra model request per eligible check. It uses the
session's selected model and a stateless `generate.text` call, so there is no
tool loop and no separate agent session.

## Assumptions

The calculator uses:

- the configured transcript cap (`maxTranscriptChars`; 20,000 in the recommended
  setup);
- about 3,500 characters of observer prompt;
- about 2,500 characters of `seen`/`known` lists in a typical session (up to
  10,000 in the worst case);
- about 300 output tokens (a short note or a short `learn: none`);
- 4 characters per token;
- `maxChecks` checks per session.

These are estimates. Tokenizers vary, code is often closer to 3.5 characters
per token, and providers may bill reasoning tokens as output.

## Recommended setup (`20000` chars, `20` checks)

| Model | Input $/M | Output $/M | Per check | 20-check session |
|---|---:|---:|---:|---:|
| DeepSeek V4.1 Flash (opencode-go) | $0.15 | $0.60 | $0.0012 | $0.023 |
| MiniMax M4 (opencode-go) | $0.80 | $3.10 | $0.0061 | $0.123 |
| Premium model (frontier pricing) | $2.00 | $10.00 | $0.016 | $0.32 |
| Local model | $0 | $0 | $0 | $0 |

Worst-case list size (10,000 characters) raises these to about $0.0014,
$0.0076 and $0.020 per check.

## Default setup (`60000` chars, `20` checks)

| Model | Per check | 20-check session |
|---|---:|---:|
| DeepSeek V4.1 Flash | $0.0027 | $0.053 |
| MiniMax M4 | $0.014 | $0.28 |
| Premium model (frontier pricing) | $0.036 | $0.72 |

The lower caps are the difference between about a cent and about seventy cents
on a premium model.

## How many checks a session gets

At the defaults (`minMessages: 8`, `every: 6`, `maxChecks: 20`):

| Assistant messages | Checks | DeepSeek V4.1 Flash | Premium model (frontier pricing) |
|---:|---:|---:|---:|
| 8 | 1 | $0.0012 | $0.016 |
| 20 | 3 | $0.0036 | $0.048 |
| 62 | 10 | $0.012 | $0.16 |
| 122 | 20 | $0.023 | $0.32 |

Fewer than 8 assistant messages costs nothing. A note already waiting blocks
new checks, and ignored notes reduce the frequency.

## Price source

Rates are the input/output list prices from the OpenCode model catalog on
2026-12-04, in USD per million tokens. They can change; check your provider's
current pricing. The local-model row assumes you pay only for your own
hardware.

## Run the calculator

```bash
node scripts/cost-estimate.mjs
node scripts/cost-estimate.mjs --worst
node scripts/cost-estimate.mjs --transcript 60000 --checks 20
node scripts/cost-estimate.mjs --json
```

Options: `--transcript`, `--prompt`, `--lists`, `--output`, `--checks`,
`--chars-per-token`, `--worst`, `--json`.

## Reduce the cost

- Keep `projects` narrow; out-of-scope sessions never call a model.
- Lower `maxTranscriptChars` (the biggest lever).
- Lower `maxChecks`; a session stops after that many checks.
- Raise `every`/`minMessages` to check less often.
- Use a cheaper or local model for the session.
- Set `enabled: false` when you do not want the observer at all.
