# What it costs

The observer makes one extra model request per eligible check. By default it
uses the session's selected model and a stateless `generate.text` call, so there
is no tool loop and no separate agent session. Setting `observerModel` decouples
the two: a premium coding session can keep a cheap, fast observer.

## Assumptions

The calculator uses:

- the configured transcript cap (`maxTranscriptChars`; 20,000 in the recommended
  setup);
- about 3,500 characters of observer prompt;
- about 2,500 characters of `seen`/`known` lists in a typical session (up to
  10,000 in the worst case);
- at most about 2,900 characters of `useful`/`dismissed` feedback examples
  (24 entries × 120 characters), usually much less; the worst-case list
  allowance below includes them;
- about 300 output tokens (a short note or a short `learn: none`);
- 4 characters per token;
- the number of checks. There is no check cap by default, so total cost scales
  with session length; a positive `maxChecks` adds a hard stop.

These are estimates. Tokenizers vary, code is often closer to 3.5 characters
per token, and providers may bill reasoning tokens as output. Bounded feedback
memory adds a small per-check input increase: at most about 700 tokens at the
worst case, often a few hundred or none, because the lists are capped and
pruned.

## A cheaper observer than the session

`observerModel` picks the model for the side call only:

```jsonc
{
  "observerModel": "opencode-go/deepseek-v4.1-flash"
}
```

At the recommended `20000` characters, a premium session model pays about
$0.016 per check, or about $0.26 per 100 assistant messages. Pointing
`observerModel` at DeepSeek V4.1 Flash drops that to about $0.0012 per check, or
about $0.018 per 100 messages, while the session stays on the premium model. The
observer does not need the session model's coding ability for a short note.

If a configured observer model fails, that check posts no note. There is no
fallback to the session model, so a broken cheap model cannot quietly turn into
premium observer spend. Reset with `/ysk reset observerModel` to return to the
session model.

## Recommended setup (`20000` chars, per check)

| Model | Input $/M | Output $/M | Per check | 100-message session (~16 checks) |
|---|---:|---:|---:|---:|
| DeepSeek V4.1 Flash (opencode-go) | $0.15 | $0.60 | $0.0012 | $0.018 |
| MiniMax M4 (opencode-go) | $0.80 | $3.10 | $0.0061 | $0.098 |
| Premium model (frontier pricing) | $2.00 | $10.00 | $0.016 | $0.26 |
| Local model | $0 | $0 | $0 | $0 |

For comparison, 20 checks (about 122 assistant messages) cost about $0.023,
$0.123 and $0.32.

Worst-case list size (10,000 characters for `seen`/`known` plus about 2,900 for
feedback) raises these to about $0.0015, $0.0082 and $0.021 per check.

## Default setup (`60000` chars, per check)

| Model | Per check | 100-message session (~16 checks) |
|---|---:|---:|
| DeepSeek V4.1 Flash | $0.0027 | $0.042 |
| MiniMax M4 | $0.014 | $0.226 |
| Premium model (frontier pricing) | $0.036 | $0.576 |

The transcript cap is the biggest lever: a premium observer costs about $0.26
per 100 messages at the recommended 20,000 characters, and about $0.58 at the
default 60,000.

## How many checks a session gets

At the defaults (`minMessages: 8`, `every: 6`, no check cap), a session gets
`1 + floor((assistant messages - 8) / 6)` checks. With the recommended 20,000
character transcript:

| Assistant messages | Checks | DeepSeek V4.1 Flash | MiniMax M4 | Premium model (frontier pricing) |
|---:|---:|---:|---:|---:|
| 8 | 1 | $0.0012 | $0.0061 | $0.016 |
| 20 | 3 | $0.0036 | $0.018 | $0.048 |
| 62 | 10 | $0.012 | $0.061 | $0.16 |
| 100 | 16 | $0.018 | $0.098 | $0.26 |
| 122 | 20 | $0.023 | $0.123 | $0.32 |
| 200 | 33 | $0.038 | $0.202 | $0.53 |

Fewer than 8 assistant messages costs nothing. A note already waiting blocks
new checks, and ignored notes reduce the frequency. With `maxChecks: 0` (the
default) the total keeps growing with the session; each additional 100
assistant messages adds about 16 checks. Set a positive `maxChecks` only when
you want a hard total stop.

## Price source

Rates are the input/output list prices from the OpenCode model catalog on
2026-12-04, in USD per million tokens. They can change; check your provider's
current pricing. The local-model row assumes you pay only for your own
hardware.

## Run the calculator

```bash
node scripts/cost-estimate.mjs
node scripts/cost-estimate.mjs --worst
node scripts/cost-estimate.mjs --transcript 20000 --checks 16
node scripts/cost-estimate.mjs --json
```

Options: `--transcript`, `--prompt`, `--lists`, `--output`, `--checks`,
`--chars-per-token`, `--worst`, `--json`.

## Reduce the cost

- Keep `projects` narrow; out-of-scope sessions never call a model.
- Lower `maxTranscriptChars` (the biggest lever).
- Set a positive `maxChecks` for an absolute stop. `0`, the default, is
  unlimited, so total cost scales with session length.
- Raise `every`/`minMessages` to check less often.
- Set `observerModel` to a cheaper or local model for the observer only.
- Use a cheaper or local model for the session.
- Set `enabled: false` when you do not want the observer at all.
