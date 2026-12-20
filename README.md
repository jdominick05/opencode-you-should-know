# You should know, for OpenCode

[![npm](https://img.shields.io/npm/v/opencode-you-should-know?label=npm&v=0.18.0)](https://www.npmjs.com/package/opencode-you-should-know)
[![license](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![CI](https://github.com/jdominick05/opencode-you-should-know/actions/workflows/ci.yml/badge.svg)](https://github.com/jdominick05/opencode-you-should-know/actions/workflows/ci.yml)

![A quiet observer that mentions the one thing: a GitHub-dark panel with the prompt ❯ opencode · watching, the white headline, a supporting paragraph, and sharp amber pixel-art YSK beside the caption one note at a time](docs/assets/hero.svg)

### Add it in one line

```jsonc
// opencode.json(c)
{ "plugins": ["opencode-you-should-know"] }
```

**No separate install.** Paste it into `opencode.json(c)`; OpenCode fetches the
package from [npm](https://www.npmjs.com/package/opencode-you-should-know). Add
the same entry to `cli.json` for the CLI/TUI panel — see
[Getting started](docs/getting-started.md) and [CLI/TUI](docs/cli-tui.md).

### How it feels

| 01 · Add it | 02 · Keep working | 03 · Get one note |
|---|---|---|
| Paste the line into your OpenCode config. That's the whole setup. | It checks quietly after a turn and stays out of the way while you work. | **Useful**, **Ask agent**, **Knew this**, **Known, good catch**, **Not useful**, or **Dismiss**. It learns from your answers. |

## What you get

- A quiet side observer: one note at a time, at the end of a turn, after 8
  assistant messages and then every 6. It never runs mid-turn, never interrupts
  the agent, and the session stays idle and keeps accepting steers while a check
  runs.
- On OpenCode Desktop, a composer pill and card (`You should know · …` or
  `Heads up · …`). In the CLI/TUI, the same status line and a `/ysk-panel` note
  panel. The native mobile app uses a server question form when a push device
  is registered.
- Each note has the line, a plain-language explanation, its basis when the
  snapshot had a timestamp (*Based on the session up to …*), and the six
  actions below with explicit feedback semantics.
- Honest status: `watching` only when the observer is reachable, enabled,
  eligible, not checking and has no failure or skip; `observer unavailable`
  and `waiting for context` are visible skips, not green states. A failed or
  timed-out side call retries once (each attempt gets the full timeout), with
  `observerFallbackModel` when set; it never falls back to the session model.
- On desktop the note is plugin-local and stays pending across prompts, image
  pastes and reloads until you act; only **Useful** and **Ask agent** attach it
  to the composer, and the agent sees it when you send. Desktop presence
  suppresses new mobile forms for that session; without a registered push
  device, mobile keeps the host's synthetic session-update card.
- Feedback memory is bounded (12 useful + 12 not-useful examples, in-context,
  no training or external service) and resettable with `/ysk reset memory`.
  `/ysk memory` shows counts plus notes dropped as stale; drops are never
  silent, and only explicit status notes are ever dropped.
- AFK mode is off by default: when on, each new note is handed to the main
  agent, which can edit files or run commands on its own model and costs a
  main-agent turn per note. Turn it off with `/ysk afk off` when you are back.

### Actions

| Action | What it does |
|---|---|
| **Useful** | Attaches the note to your prompt and records a positive example. |
| **Ask agent** | Attaches the note to your prompt and is neutral (records no feedback). |
| **Knew this** | Records only `known` so the topic is not offered again, and removes earlier feedback for the topic. |
| **Known, good catch** | Records `known` plus a positive example without attaching the note; the topic is not offered again and similar styles are preferred. |
| **Not useful** | Removes the note and records a negative example. |
| **Dismiss** | Removes the note neutrally without marking it bad. |

See [Using it](docs/using-it.md) for the card, status states, persistence,
mobile forms, feedback memory and AFK, and [How it works](docs/how-it-works.md)
for the check pipeline.

## Compatibility

- **OpenCode Desktop GUI:** requires **OpenCode Desktop 2.6.4+** (GUI contract
  **1.22**, a Psychoscript folder plugin in `gui/plugin.toml`). The legacy
  Electron `.cjs` GUI bundle is no longer supported.
- **Minimum package release:** the Psychoscript GUI ships in **0.18.0** (a
  pre-1.0 breaking minor). **0.17.2 is the last release with the legacy
  Electron GUI.**
- **Older Desktop:** pin `opencode-you-should-know@0.17.2` and do not update to
  `0.18.0`. A `^0.17.2` range will not pull `0.18.0`.
- **Server and CLI/TUI:** unchanged; they still load from the same package on
  OpenCode 2.4.x and compatible servers.

## Early access (pre-1.0)

> **Early access (pre-1.0).** This is pre-release software: options, persisted
> state and behavior may change without notice between 0.x releases. There is
> no compatibility, support or response-time guarantee. The package is public
> on npm for convenience, but it is not promoted until 1.0.0.

See [Early access](docs/early-access.md) for what is deliberately deferred
until 1.0.0.

## Configure it

Recommended setup: scope the observer to your projects, run it on a cheaper
model, and cap the transcript. `maxChecks` is omitted (unlimited).

```jsonc
{
  "plugins": [
    {
      "package": "opencode-you-should-know",
      "options": {
        "projects": ["/absolute/path/to/your/repo"],
        "observerModel": "opencode-go/deepseek-v4.1-flash",
        "maxTranscriptChars": 20000
      }
    }
  ]
}
```

`/ysk` shows status and changes settings live without editing the config:
`/ysk enabled on|off`, `/ysk afk on|off`, `/ysk memory`, and
`/ysk reset memory`. See [Configuration](docs/configuration.md) for every option
and command, [Cost](docs/cost.md) for estimates and the calculator, and
[Privacy](docs/privacy.md) for what each check sends.

## Documentation

| Guide | What it covers |
|---|---|
| [Docs index](docs/README.md) | All guides, grouped by task |
| [Getting started](docs/getting-started.md) | Desktop and CLI/TUI install, first check |
| [Using it](docs/using-it.md) | Pill and card, status states, actions, memory, mobile, AFK |
| [CLI/TUI](docs/cli-tui.md) | Terminal setup, `/ysk-panel`, keys, presence |
| [Configuration](docs/configuration.md) | Every option, `/ysk` forms, scope, cadence, models, AFK |
| [Cost](docs/cost.md) | Per-check estimates, 100-message sessions, calculator |
| [Privacy](docs/privacy.md) | What is sent, redaction, local storage, scope |
| [How it works](docs/how-it-works.md) | Checks, transcript fidelity, RPC, storage, limits |
| [Troubleshooting](docs/troubleshooting.md) | Symptom-to-cause fixes |
| [Early access](docs/early-access.md) | Pre-1.0 status and what is deferred to 1.0.0 |
| [Development](docs/development.md) | Tests, demos, project layout, tooling |

## Contributing

Bug reports with a minimal reproduction are welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md). Development commands and project layout are
in [Development](docs/development.md); contribution and agent rules are in
[AGENTS.md](AGENTS.md). Report vulnerabilities privately via
[SECURITY.md](SECURITY.md).

## License

AGPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Inspired by the idea of a second pair of eyes on long agent runs.
