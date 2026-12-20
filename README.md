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

## What it looks like

Terminal-style examples of the same note in both modes.

### CLI/TUI

```text
Heads up · The backup restore was never verifi…
❯ Ask OpenCode anything…

/ysk-panel
  You should know
  Heads up
  The backup restore was never verified.
  Based on the session up to 2026-12-20T17:02:00.000Z

  The runbook deletes the old volume before confirming a restore works.
  Verify a restore on a copy first, or add a rollback step.

  Actions
  u  Useful             Deliver the note to the agent and record useful feedback.
  a  Ask agent          Deliver the note to the agent. Asking is neutral.
  k  Knew this          Record the topic as known so it is not offered again.
  g  Known, good catch  Record the topic as known and keep a useful example: not offered again, but similar styles are preferred.
  n  Not useful         Clear the note and record not-useful feedback.
  d  Dismiss            Clear the note without recording a verdict.
  Esc closes the panel; /ysk-panel opens it again.
```

### OpenCode Desktop

```text
OpenCode Desktop — above the composer

  [ Heads up · The backup restore was never verifi… ]
  +--------------------------------------------------------------------+
  |  Ask OpenCode anything…                                        ↑   |
  +--------------------------------------------------------------------+

  Click the pill — the note card opens:

  +-- ! HEADS UP ------------------------------------------------------+
  |  The backup restore was never verified.                            |
  |  Based on the session up to 2026-12-20T17:02:00.000Z               |
  |                                                                    |
  |  The runbook deletes the old volume before confirming a restore    |
  |  works. Verify a restore on a copy first, or add a rollback step.  |
  |                                                                    |
  |  [ Useful ] [ Ask agent ] [ Knew this ] [ Known, good catch ]      |
  |  [ Not useful ] [ Dismiss ]                                        |
  +--------------------------------------------------------------------+
```

## What you get

- A quiet side observer: one note at a time. It checks after a turn — never
  mid-turn — starting after 8 assistant messages, then every 6. The session
  stays idle and keeps accepting prompts while it checks.
- Status is honest: `watching` means connected and eligible — not that a check
  will find something. Paused, out of scope, failed, observer unavailable and
  waiting for context each show their own state. A failed check retries once
  with the fallback model when set; it never silently falls back to the
  session model.
- On desktop, a note waits until you choose an action; prompts, image pastes
  and reloads do not clear it. Only **Useful** and **Ask agent** put it in your
  prompt, and the agent sees it when you send. When the desktop app has a
  session open, new mobile forms for it are suppressed.
- Feedback memory is small and local: 12 useful and 12 not-useful examples,
  with no training or external service; clear it with `/ysk reset memory`.
  `/ysk memory` shows counts and notes dropped as stale.
- AFK mode is off by default. When on, each new note goes to the main agent,
  which can edit files or run commands on its own model and costs a main-agent
  turn per note. Turn it off with `/ysk afk off` when you are back.

### Actions

| Action | What it does |
|---|---|
| **Useful** | Attaches the note to your prompt and records a positive example. |
| **Ask agent** | Attaches the note to your prompt; neutral, records no feedback. |
| **Knew this** | Marks the topic as known so it is not offered again, and removes earlier feedback for it. |
| **Known, good catch** | Marks the topic as known and keeps a positive example, without attaching the note. |
| **Not useful** | Removes the note and records a negative example. |
| **Dismiss** | Removes the note neutrally; records no feedback. |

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
> on npm, but it is still pre-1.0 software.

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
