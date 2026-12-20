# Getting started

`opencode-you-should-know` is a side observer for OpenCode. It runs at the end
of a turn and occasionally adds one note above your prompt about the one thing
you might have missed: a quiet tradeoff, a result that looks right but isn't,
or a consequence that is easy to lose in a long run. It never runs mid-turn or
interrupts the running agent.

Version 0.18.0 is pre-release software; see [Early access](early-access.md).

## Install on Desktop

Add the plugin to your global `opencode.json(c)`:

```jsonc
{
  "plugins": ["opencode-you-should-know"]
}
```

OpenCode fetches the package from npm when it loads; there is no separate npm
install step. Use the global config (`~/.config/opencode/opencode.json(c)`) for
the desktop app: the GUI part is loaded from the plugins configured there, while
a project-only config runs the server part but may not show the pill.

The desktop GUI is a Psychoscript folder plugin (`gui/plugin.toml`, GUI
contract 1.22) and requires **OpenCode Desktop 2.6.4+**; it ships in **0.18.0**.
Older Desktop users must pin `opencode-you-should-know@0.17.2` and must not
update to `0.18.0` — see [Compatibility](../README.md#compatibility).

## Install for CLI/TUI

The server part loads from `opencode.json(c)`. For the terminal panel, add the
same package to the CLI config as well:

```jsonc
// ~/.config/opencode/cli.json (or $XDG_CONFIG_HOME/opencode/cli.json)
{
  "plugins": ["opencode-you-should-know"]
}
```

`cli.json` is the CLI-only surface that lets the terminal load the package's
`./tui` export; the server part still supplies the observer, tools and RPC from
`opencode.json(c)`. A local checkout needs its absolute path in both files.
See [CLI/TUI](cli-tui.md).

OpenCode reloads config live; no restart is needed.

## First check

Checks run only at the end of a turn, triggered by OpenCode's public
`session.execution.succeeded`, `session.idle` or idle `session.status` events
(the `experimental.idle` hook remains for compatibility), never on a timer. A
normal session gets its first check after 8 assistant messages and then one
every 6 new assistant messages. No check runs for a subagent/child session, an
out-of-scope session, a disabled plugin, or while a note is waiting in the
inbox or pending as a desktop note.

## Recommended setup

Scope the observer to your projects, give it a cheaper model, and cap the
transcript:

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

`maxTranscriptChars` bounds each check and the cadence bounds how often checks
run. `maxChecks` is an optional total cap; omit it (or set `0`) for unlimited.
`projects` is an allowlist: a session outside it is skipped before the
transcript is read. Omit `projects` to allow every project. `observerModel` is
optional: omit it to use the session's selected model, or set it to keep a
premium coding session while the observer runs on a cheaper model. See
[Configuration](configuration.md) for scope semantics, every option and the
full cadence.

## Where it appears

- **OpenCode Desktop:** the composer pill shows `You should know · …` or
  `Heads up · …`; the card opens with the note, explanation, optional basis and
  actions. See [Using it](using-it.md).
- **CLI/TUI:** a `You should know · …` status line above the composer and the
  `/ysk-panel` note panel. See [CLI/TUI](cli-tui.md).
- **Native mobile app:** a server question form when a push device is
  registered, with the same six actions and a free-text answer; otherwise the
  host's synthetic session-update card. See [Using it](using-it.md#mobile-forms).

Continue with [Using it](using-it.md), [Configuration](configuration.md) or
[CLI/TUI](cli-tui.md).
