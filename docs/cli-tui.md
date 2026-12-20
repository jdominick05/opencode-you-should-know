# CLI/TUI

The package exports a TUI part as `./tui`. It loads in the terminal when the
package is listed in `cli.json`; the server part still supplies the observer,
tools and RPC from `opencode.json(c)`.

## Setup

Add the package to the global `opencode.json(c)` (server part) and to the CLI
config:

```jsonc
// ~/.config/opencode/cli.json (or $XDG_CONFIG_HOME/opencode/cli.json)
{
  "plugins": ["opencode-you-should-know"]
}
```

`cli.json` is the CLI-only surface that loads the package's `./tui` export. A
local checkout needs its absolute path in both files. OpenCode reloads config
live; no restart is needed. See [Getting started](getting-started.md) for the
server config and recommended setup.

## Status line

The session composer shows `You should know · …` with the same states as the
desktop pill: watching, watching · AFK, checking, check failed, observer
unavailable, waiting for context, paused, out of scope and connecting. The same
honesty rules apply: `watching` is shown only when the observer is reachable,
enabled, eligible, not checking, AFK is off, and there is no recorded failure or
skip. See [Status states](using-it.md#status-states) for what each state means
and how retries work.

The desktop pill is desktop-only. The terminal uses its own status line and
panel, and the native mobile app still uses server forms.

## Note panel

`/ysk-panel` opens the session panel. It is also in the command palette as
**You should know: open note panel**, with `/ysk-note` as an alias. The panel
shows the note tag, line, title, full explanation and, when the note carries
one, its basis line (*Based on the session up to …*).

| Key | Action | What it does |
|---|---|---|
| `u` | **Useful** | Sends the note to the agent immediately and records a positive example. |
| `a` | **Ask agent** | Sends the note to the agent immediately and is neutral (records no feedback). |
| `k` | **Knew this** | Records only `known` and removes earlier feedback for the topic; nothing is delivered. |
| `g` | **Known, good catch** | Records `known` plus a positive example without delivering the note. |
| `n` | **Not useful** | Removes the note and records a negative example. |
| `d` | **Dismiss** | Clears the note neutrally without a verdict. |

The semantics match the desktop and mobile actions; see [Actions](using-it.md#actions)
for the full action details. A failed delivery or storage write leaves the note
pending for retry.

The terminal has no composer-attachment API, so TUI **Useful** and **Ask
agent** send the note as a prompt immediately and the agent starts a turn.
Desktop **Useful** and **Ask agent** attach it to the composer and wait for you
to send.

## Presence and server ownership

While a session is open, the TUI sends a presence heartbeat about every 30
seconds. That keeps a note produced during the session in the shared
pending-note state instead of the synthetic inbox, adopts a note that was queued
before the TUI opened, and suppresses new mobile forms for that session.

The terminal part does not run checks or model calls itself; the server owns
both.

The `/ysk` commands (`/ysk:status`, `/ysk:memory`, `/ysk:reset-memory`,
`/ysk:afk on|off`, and the root `/ysk ...` forms) are server commands; while TUI
presence is active their output is shown through a TUI confirmation toast and
inside `/ysk-panel` (beside AFK mode state) without queuing a synthetic message
into the session context. Without Desktop/TUI presence they fall back to a
synthetic card with a descriptive summary. See [Configuration](configuration.md)
for the full command list.
