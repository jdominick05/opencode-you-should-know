# Configuration

The plugin reads its options from its entry in `opencode.json(c)`.

## Where to put it

For the desktop app, use the global config at
`~/.config/opencode/opencode.json` (or `opencode.jsonc`). The GUI part is loaded
from the plugins configured there; a project-only config runs the server part
but may not show the desktop pill.

The Psychoscript GUI (`gui/plugin.toml`, contract 1.22) requires OpenCode
Desktop 2.6.4+ and ships in package release 0.18.0. Package 0.17.2 is the last
release with the legacy Electron GUI: older Desktop users must pin
`opencode-you-should-know@0.17.2` and must not update to 0.18.0.

The simplest entry:

```jsonc
{
  "plugins": ["opencode-you-should-know"]
}
```

A clone or a local checkout uses a path instead (the desktop GUI is loaded from
`gui/plugin.toml` directly; there is no GUI build step):

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-you-should-know",
      "options": {
        "projects": ["/absolute/path/to/your/repo"]
      }
    }
  ]
}
```

## Options

| Option | Type | Default | Meaning |
|---|---|---:|---|
| `enabled` | boolean | `true` | Turn the observer off without removing the plugin. |
| `mobileForms` | boolean | `true` | Send a server question form to a registered mobile push device. |
| `afk` | boolean | `false` | Hand each new note to the main agent to triage with its own model, context and tools. |
| `observerModel` | string or object | unset | Model for the side call: `"provider/model"` or `{ "providerID": "...", "id": "...", "variant": "..." }`. Unset uses the session model. |
| `observerFallbackModel` | string or object | unset | Model for the single fallback attempt after the primary fails or times out, same shapes as `observerModel`. Unset retries the primary model. |
| `sideCallTimeoutMs` | integer | `90000` | Per-attempt side-call timeout in milliseconds, bounded to `10..119000`. The fallback gets the same budget after the lease is reacquired. |
| `projects` | string[] | `[]` | Absolute directory prefixes where checks may run. Empty means every project. |
| `exclude` | string[] | `[]` | Absolute prefixes to skip even when allowed. |
| `every` | integer | `6` | New assistant messages between checks. Minimum 2. |
| `minMessages` | integer | `8` | Assistant messages before the first check. Minimum 2. |
| `maxChecks` | integer | `0` | Optional safety cap per session. `0` means unlimited; a positive value stops after that many checks. |
| `maxTranscriptChars` | integer | `60000` | Transcript characters sent to the side model. |

`enabled: false` still registers the tools and `/ysk`, so
`you_should_know_check` can be called explicitly and settings can be changed;
automatic checks stop.

## Changing settings with `/ysk`

`/ysk` is a plugin command that reads and writes overrides in OpenCode's plugin
storage. It never edits `opencode.json`, so the file stays user-owned and the
config remains the default. Every form is also registered directly as a
namespaced `/ysk:<name>` slash command for autocomplete in the slash picker.

![OpenCode Desktop slash picker filtered to /ysk: showing the namespaced /ysk:* commands with descriptions](assets/desktop-slash-commands.png)

| Form | Namespaced slash command | Effect |
|---|---|---|
| `/ysk` or `/ysk status` | `/ysk:status` | Status: enabled, checks used (with the cap when one is set), cadence, transcript cap, mobile forms, AFK mode, observer model, observer fallback model, allowlist/exclude counts, and which keys are overrides. |
| `/ysk help` | `/ysk:help` | The accepted forms. |
| `/ysk memory` | `/ysk:memory` | Counts for useful, dismissed, known, seen and stale dropped, plus short `tag: line` entries for the last 10 stale-dropped notes. Feedback examples themselves are not printed. |
| `/ysk enabled on\|off` | `/ysk:enabled on\|off` | Turn automatic checks on or off. |
| `/ysk mobileForms on\|off` | `/ysk:mobileForms on\|off` | Send or skip mobile question forms. |
| `/ysk afk on\|off` | `/ysk:afk on\|off` | Hand new notes to the main agent instead of waiting for a card. |
| `/ysk observerModel <provider/model>` | `/ysk:observerModel <provider/model>` | Use this model for the side call. Add `#variant` for a precise variant. |
| `/ysk observerFallbackModel <provider/model>` | `/ysk:observerFallbackModel <provider/model>` | Use this model for the fallback attempt. Unset retries the primary model. |
| `/ysk every <2-100>` | `/ysk:every <2-100>` | New assistant messages between checks. |
| `/ysk minMessages <2-100>` | `/ysk:minMessages <2-100>` | Assistant messages before the first check. |
| `/ysk maxChecks <0-200>` | `/ysk:maxChecks <0-200>` | Optional safety cap per session; `0` means unlimited. Lowering a positive cap below the current count stops new checks. |
| `/ysk transcript <8000-200000>` | `/ysk:transcript <8000-200000>` | Transcript characters sent to the side model. |
| `/ysk projects add\|remove\|set <absolute path>` | `/ysk:projects add\|remove\|set <absolute path>` | Change the allowlist. `add` and `remove` keep the other entries; `set` replaces the list with one path. |
| `/ysk exclude add\|remove\|set <absolute path>` | `/ysk:exclude add\|remove\|set <absolute path>` | Change the exclusion list the same way. |
| `/ysk reset [key\|all]` | `/ysk:reset [key\|all]` | Remove one settings override, or all of them, and fall back to the config. This does not clear feedback memory. |
| `/ysk reset memory` | `/ysk:reset-memory` | Clear the useful and dismissed feedback examples and the stale-dropped count and notes; known and seen stay. |

Overrides are versioned under one storage key with an `updatedAt`. Every loaded
plugin instance re-reads them before a check, so a change applies without a
reload. A write merges into the latest record rather than replacing it, so an
instance that loaded earlier cannot drop a newer setting.

Values are validated before anything is written. An integer outside its range,
an unknown boolean, a relative path or an unknown form is refused with the
accepted range; no partial write is made. Status and confirmations report counts
and override keys, not project paths. When OpenCode Desktop or CLI/TUI presence
is active, `/ysk` delivers its output through a confirmation toast and the
Desktop status popover / CLI/TUI `/ysk-panel` without queuing a synthetic
message into the session inbox or model context; clients without Desktop/TUI
presence (or if storing the notice fails) receive a synthetic card with a
descriptive single-line summary (`You should know: …`). While `afk` is on,
active sessions show `You should know · watching · AFK` in the pill and status
line.

## Feedback memory

The observer keeps one bounded global feedback entry list; the prompt views
expose up to 12 `useful` and 12 `dismissed` examples. Each example is
`tag: line`, capped at 120 characters and keyed by the full note line. Entries
live in plugin storage next to `known` and `seen`, merge across plugin instances
by key and newest timestamp under a short `memory:write` lease, and do not
depend on a project. Only pending local mutations are merged, so a stale
instance cannot restore an evicted or known-removed entry. An explicit verdict
is acknowledged only after the read-merge-write succeeds; a failed read or write
keeps the mutation pending for retry and the tool reports failure.

- **Useful** on desktop or mobile sends the note like **Ask agent** and records
  `useful`.
- **Not useful** on desktop or mobile records `dismissed`.
- AFK adds `you_should_know_feedback` with `{ id, verdict }` (the AFK prompt's
  note id) or `{ line, verdict }`; the main agent calls it with `useful` after
  acting or `not_useful` for noise.
- **Knew this** / `you_should_know_mark_known` records `known` and removes the
  line from both feedback views.
- **Known, good catch** / `you_should_know_feedback` with `known_useful`
  records a `useful` example first and then `known` preserving it (removing
  any older entry for the line), so the topic is not offered again but similar
  styles are preferred. A failed useful write leaves prior feedback and
  `known` unchanged; a failed known write leaves the useful entry stored and
  the note pending, and a retry converges to known + useful. The stored
  verdict is `useful`; `/ysk memory` counts it as
  useful and the topic counts as known.
- **Ask agent**, custom mobile text and **Dismiss** are neutral: they explain or
  clear the note and record nothing. An empty form answer also dismisses
  neutrally.

A later opposite verdict moves the topic to the newest position, so duplicate
verdicts do not grow the views. There is no training,
embedding, vector store or external memory service: the lists are sent as
in-context examples in the observer prompt, at a small per-check token cost.
They are local and resettable with `/ysk reset memory`. The reset reads the
shared state first and reports failure without writing if that read fails, so it
cannot erase another instance's known/seen entries with a default snapshot.
`/ysk memory` shows counts for those lists, plus the stale-dropped count and
notes: notes dropped by the freshness re-check are listed there as short
`tag: line` entries (the last 10), never silently swallowed, and the reset
clears them with the feedback.

## Mobile forms

The native OpenCode mobile app cannot load GUI plugins. It does render server
forms and push a notification for them. With `mobileForms` left at its default
`true`, a note is offered as a question card on the phone:

- the card header is the note tag (`You should know` or `Heads up`);
- the body is the note line, plus the basis line (*Based on the session up to …*)
  when the note carries one;
- the choices are `Useful`, `Ask agent`, `Knew this`, `Known, good catch`,
  `Not useful` and `Dismiss`;
- a typed custom answer is sent with the note as an `Ask agent` instruction;
  an empty answer is treated as a neutral `Dismiss`;
- `Useful` sends the note like `Ask agent` and records a useful example,
  `Not useful` records a dismissed example, `Knew this` records the topic as
  known and clears both views, `Known, good catch` records the topic as known
  plus a useful example without sending the note, and
  `Ask agent`/custom text/`Dismiss` record nothing.

The desktop GUI and CLI/TUI also render the note. While a session is mounted
there, the client sends a presence heartbeat on mount, on session change and
about every 30 seconds. If that session had desktop presence in the last 90 seconds, a new note
is stored as plugin-local `desktop-note:<sessionID>` state instead of an inbox
item or a mobile form; it stays pending until **Useful**, **Ask agent**,
**Knew this**, **Known, good catch**, **Not useful** or **Dismiss**, across
prompts, image pastes and
reloads. A plugin note already queued in the inbox before the GUI mounted is
adopted into that state and cancelled from the inbox on the next heartbeat.
Otherwise presence leaves an
existing form and its inbox note alone; only a plugin note being adopted into
desktop state has its paired form and inbox item cancelled.

The plugin asks the local OpenCode service for registered push devices before
it creates a form. If there is no device, it sends nothing extra and mobile keeps
the host's synthetic session-update card. The device check is cached for about
a minute. Dismissing the desktop card, delivering the inbox note, or closing the
form on the phone cancels the other side; answering the form settles both.
Answering with custom text queues a prompt that contains the note and the
person's instruction.

Set `"mobileForms": false` to skip server forms. Without desktop presence the
note then stays on the synthetic-message path; with desktop presence it uses the
plugin-local desktop note.
Discovery and API failures are logged without credentials and never block the
desktop pill or the note itself.

## AFK mode

`afk` is a global setting, off by default. Turn it on with `/ysk afk on` (or
`"afk": true` in the options) when you are stepping away.

While it is on, a newly produced note is not posted as a synthetic inbox item
or a desktop note. Instead the plugin sends one prompt to the note's session:

- the note id (`note id: n17-g1`, generation-tagged), tag, line and explanation;
- if you already knew it, call `you_should_know_mark_known` with the id (or a
  distinctive part of the line; exact typographic punctuation is not needed)
  and briefly say so;
- otherwise, if it is valid and actionable, act on it now without asking, then
  call `you_should_know_feedback` with `useful`;
- if it is noise or not actionable, call `you_should_know_feedback` with
  `not_useful` and do nothing else.

The prompt adapts to presence. With recent desktop/TUI presence (the 90-second
presence key) or a user message in the last few minutes, it says the person is
present and tells the agent to confirm before any destructive or irreversible
action; with no recent presence it keeps the away wording ("do not wait for
me"). The id mapping is bounded per session in the issuing instance's memory
and is also persisted to a bounded shared map in plugin storage (the last 200
issued ids). That map stores no note text — only the id, its session, a
SHA-256 hash of the normalized line, and the tag — and the line is recorded
in `seen` and persisted before the prompt is sent, so an id delivered by one
instance resolves through another instance or after a restart in the same
session by finding its line in `seen`, while that line is still there. Maps
written by 0.17.1, whose entries still hold the note line, are migrated on
the first read or write after upgrade: each line is replaced by its hash
key and the map is rewritten under the write lease, so the old text leaves
shared storage. Upgrade caveat: a still-running 0.17.1 instance can write
`{line}` entries back into the same shared key afterwards, and 0.17.2 cannot
prevent an old writer from doing so — mixed 0.17.1/0.17.2 instances do not
guarantee legacy note text is gone. Restart or upgrade every OpenCode
service/plugin instance to 0.17.2 before relying on the migration. Ids are
generation-tagged, so an id from a previous plugin
lifetime (or from before a session was evicted from the bounded registry)
can never alias a new note: resolution always uses the exact id for the
exact session. An unknown or pruned id, or one whose line has left `seen`,
records nothing and the agent falls back to a distinctive part of the line.

The main agent answers with its own model, session context and tools. The
`observerModel` setting still applies only to the observer's separate side call;
AFK never changes the main agent's model.

No synthetic note, mobile form, waiting marker or desktop note is created. The
line is still recorded in `seen`, so the observer does not offer it again; a
`you_should_know_mark_known` call moves it to `known`, while
`you_should_know_feedback` records `useful`, `not_useful` or `known_useful`
(known plus a useful example, in that order) for the bounded
memory. If the prompt cannot be sent, the plugin falls back to the normal
synthetic note and mobile form, so the note is not lost.

AFK affects notes created while it is on. Notes that were already pending when
you enabled it are not triaged retroactively. The triage turn follows the normal
cadence, so a later check can still run after the agent finishes.

> **Warning:** AFK adds one main-agent turn per note, usually on the session's
> more expensive model, and the agent can edit files or run commands without
> asking. Turn it off with `/ysk afk off` when you are back.

## Scope

`projects` and `exclude` are matched against the **session's directory**, not
the directory where the plugin is installed.

- A session is in scope when it equals a `projects` entry or is below it.
- If `projects` is empty, every project is in scope.
- An `exclude` match wins over any `projects` match.
- Prefix matching respects path boundaries: `/work/app` matches
  `/work/app/src` but not `/work/app2`.
- Windows and POSIX separators compare after normalising to `/`; Windows paths
  compare case-insensitively.
- A session with no known directory is out of scope when `projects` is
  non-empty.

The scope check runs before the transcript is read, so an out-of-scope session
costs no model call.

## Cadence

Checks run only at the end of a turn, from OpenCode's public
`session.execution.succeeded`, `session.idle` or idle `session.status` events.
The `experimental.idle` hook is kept for compatibility.

- First check at `minMessages` assistant messages (default 8).
- Then one check per `every` new assistant messages (default 6).
- No check while a note is waiting in that session's inbox or a desktop note is
  pending.
- With `afk` on, a note delivered to the main agent does not create a waiting
  inbox item; the next check still follows the cadence after the triage turn.
- No check for child/subagent sessions.
- No check after a positive `maxChecks` cap is reached. `0`, the default, is
  unlimited.
- Ignored notes add backoff: the skip count is
  `min(16, 2^(ignored - 3))`.

A session with 8, 20 and 62 assistant messages therefore gets about 1, 3 and 10
checks at the defaults. With no check cap, total cost grows with session length;
set a positive `maxChecks` only for an absolute stop.

## Recommended setup

This is the cost/privacy balance the project uses:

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

`maxChecks` is omitted because `0` (the default) is unlimited. Add a positive
value only when you want a hard total stop for the session.

On Windows, either use forward slashes (`C:/work/app`) or escape backslashes in
JSON (`C:\\work\\app`).

## Model

The side call uses the **session's selected model** by default. `observerModel`
lets the observer use a different model without changing the session:

```jsonc
{
  "observerModel": "opencode-go/deepseek-v4.1-flash"
}
```

The string form is `providerID/modelID`; the first `/` separates the two, so
model IDs that contain `/` keep working (`openrouter/anthropic/claude-sonnet-4`).
Add an optional `#variant` suffix, or use the object form for a precise variant:

```jsonc
{
  "observerModel": {
    "providerID": "opencode-go",
    "id": "deepseek-v4.1-flash",
    "variant": "fast"
  }
}
```

An absent or empty value means the session model, exactly as before. Provider,
model ID and variant must be non-empty and contain no whitespace or control
characters. An invalid config value is logged and ignored, so the observer
falls back to the session model. An invalid `/ysk observerModel` value is
refused and changes nothing.

When a configured model is present, the observer passes it straight to
`generate.text` and does not look up the session or default model. It never
silently falls back to the session model, which would hide a cost surprise. Use
`/ysk observerModel <provider/model>` to set the override and
`/ysk reset observerModel` to return to the config.

A check makes up to two sequential side-call attempts. The primary gets the full
`sideCallTimeoutMs` (default `90000`, bounded to `10..119000`). If it fails or
times out, the check releases the check lease and acquires a fresh one before
the fallback, so the fallback gets its own full budget. If the fresh lease cannot
be acquired, the check records a failure and stops; it never runs the fallback on
the stale lease. `observerFallbackModel` selects a different fallback model;
when it is unset, the fallback retries the primary model. A primary success skips
the fallback, and only two failed attempts record `check failed`/`lastError`.
The session record is persisted before the side call, so another instance sees
the advanced cadence during the lease-reacquisition gap and does not duplicate
the check.

**Do not set `sideCallTimeoutMs: 180000`.** The check lease is 120 seconds, so a
single 180s attempt can outlive its lease. Each single side call must be at most
119s; two attempts are possible only because the lease is released and
reacquired between them.

`/ysk` shows `observer model: provider/model` or `observer model: same as
session`, and `observer fallback model: provider/model` or `same as primary`,
with `(override)` when the value came from the command.

## Disable

- Set `"enabled": false` in the options, or
- remove the plugin entry, or
- remove the package.

The GUI and server parts unload on the next config reload.
