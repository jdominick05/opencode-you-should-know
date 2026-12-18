# You should know, for OpenCode

[![npm](https://img.shields.io/npm/v/opencode-you-should-know?label=npm&v=0.17.2)](https://www.npmjs.com/package/opencode-you-should-know)
[![license](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![CI](https://github.com/jdominick05/opencode-you-should-know/actions/workflows/ci.yml/badge.svg)](https://github.com/jdominick05/opencode-you-should-know/actions/workflows/ci.yml)

A side observer for OpenCode. While you work, it watches the session and
occasionally surfaces **one thing you might have missed**: a quiet tradeoff, a
result that looks right but isn't, or a consequence that is easy to lose in a
long run.

On OpenCode Desktop it shows up as a native composer pill. In the CLI/TUI it
shows a `You should know · …` status line above the composer and a
`/ysk-panel` panel with the note and its actions.

> **Illustration** — the desktop pill and its popover card:
>
> ![The You should know pill and card](docs/assets/card.svg)

Add `"plugins": ["opencode-you-should-know"]` to your `opencode.json(c)`; OpenCode fetches it from [npm](https://www.npmjs.com/package/opencode-you-should-know). There is no separate npm install step.

For the CLI/TUI panel, add the same package to the CLI config as well:

```jsonc
// ~/.config/opencode/cli.json (or $XDG_CONFIG_HOME/opencode/cli.json)
{
  "plugins": ["opencode-you-should-know"]
}
```

The server part still loads from `opencode.json(c)`; `cli.json` is the CLI-only
surface that lets the terminal load the package's `./tui` export. A local
checkout needs its absolute path in both files.

## Early access (pre-1.0)

> **Early access (pre-1.0).** This is pre-release software: options, persisted
> state and behavior may change without notice between 0.x releases. There is
> no compatibility, support or response-time guarantee. The package is public
> on npm for convenience, but it is not promoted until 1.0.0.

See [Not available until 1.0.0](#not-available-until-100) for what is
deliberately deferred.

## Compatibility

- **OpenCode Desktop GUI:** requires **OpenCode Desktop 2.6.4+** (GUI contract
  **1.22**, a Psychoscript folder plugin with `gui/plugin.toml`). The legacy
  Electron `.cjs` GUI bundle is no longer supported.
- **Minimum package release:** the Psychoscript GUI ships in **0.18.0** (a
  pre-1.0 breaking minor). **0.17.2 is the last release with the legacy
  Electron GUI.**
- **Older Desktop:** pin `opencode-you-should-know@0.17.2` and do not update
  an older Desktop to `0.18.0`. A `^0.17.2` range will not pull `0.18.0`.
- **Server and CLI/TUI:** unchanged; they still load from the same package on
  OpenCode 2.4.x and compatible servers.

## Quick start

Add the plugin to your global `opencode.json(c)`:

```jsonc
{
  "plugins": ["opencode-you-should-know"]
}
```

Add the same entry to the CLI config for the terminal panel:

```jsonc
// ~/.config/opencode/cli.json
{
  "plugins": ["opencode-you-should-know"]
}
```

OpenCode reloads config live; no restart is needed. The first check happens at
the end of a turn, after 8 assistant messages.

### Recommended setup

The observer is most useful when it is scoped and rate-limited:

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

`projects` is an allowlist. A session outside it is skipped before the
transcript is read. Omit it to allow every project.

`observerModel` is optional. Omit it to use the session's selected model; set
it to keep a premium coding session while the observer runs on a cheaper model.

## What you get

- On desktop, a pill above the composer: `You should know · …` or
  `Heads up · …`. In the CLI/TUI, the same status appears as a line above the
  composer and in the `/ysk-panel` panel.
- A persistent `You should know · watching` status when the observer is enabled
  and no note is pending, with a small pulsing heartbeat dot on desktop. A check
  shows `You should know · checking…`; a pending note replaces both. Disabling
  the observer shows `You should know · paused` instead of claiming to watch,
  and a session whose server has not answered a status poll shows
  `You should know · connecting…` with a static gray dot instead of a false
  heartbeat. A session outside `projects`, or inside `exclude`, shows
  `You should know · out of scope` with a static gray dot and is not checked;
  add the project to `projects` or remove it from `exclude` to enable watching.
  If the last completed check failed, the status shows
  `You should know · check failed` with a static amber dot and the menu shows
  the last successful check time and the error. A check that stops before the
  side model runs does not count as a success: no usable model shows
  `You should know · observer unavailable`, and an empty transcript shows
  `You should know · waiting for context`, both with a static dot. Watching is
  only shown when the latest recorded outcome is not a skip or failure; it means
  the server is connected and the session is eligible, not that checks succeed.
  The skipped and not-configured states are distinct from watching. The
  heartbeat pill is desktop-only; the CLI/TUI uses its own panel, and the native
  app has no plugin pill slot.
- A failed or timed-out side call is retried once. Each attempt gets the full
  `sideCallTimeoutMs` (up to 119s, never 180s); after a primary timeout the
  check lease is released and reacquired so the fallback has its own safe
  budget. Set `observerFallbackModel` to use a different model, or leave it
  unset to retry the same model. A fallback success is a normal watching state;
  only two failures show `check failed`.
- The session stays idle while a check runs and keeps accepting steers.
- A card with the full note, a plain-language explanation, and:
  - **Useful** — attach the note to your prompt like **Ask agent**, then record
    a positive example. You add the question and send it; the note is identical.
  - **Ask agent** — attach the note to your prompt; you add the question and
    send it. Asking is neutral: it records no feedback because you may be
    asking the agent to verify a suspect note.
  - **Knew this** — record the topic so it is not offered again, and remove
    any earlier feedback example for that topic.
  - **Known, good catch** — the topic is already known, so record it (it is
    not offered again) but keep a positive example: the catch was still
    worth making, so similar styles are preferred. Unlike **Useful** it does
    not attach the note to your prompt.
  - **Not useful** — remove it and record a negative example.
  - **Dismiss** — remove it. This is neutral: it does not mark the note bad.
- When the transcript snapshot had a timestamp, the note also shows its basis —
  *Based on the session up to …* — in the card, the synthetic note, the AFK
  prompt, the CLI/TUI panel and the mobile form description. A note built from
  a snapshot with no message timestamp shows no basis line.
- On the desktop the note is plugin-local and stays pending until you choose
  **Useful**, **Ask agent**, **Knew this**, **Known, good catch**, **Not useful**
  or **Dismiss**. Sending an unrelated prompt, pasting an image or reloading the
  plugin does not deliver or clear it; only **Useful** and **Ask agent** put it
  into the composer, and the agent sees it when you send.
- The note does not interrupt the running agent.
- On the native mobile app, the same note arrives as a server question form
  with **Useful**, **Ask agent**, **Knew this**, **Known, good catch**,
  **Not useful** and **Dismiss**, plus a free-text answer. **Useful** and
  **Ask agent** send the note to the main agent; **Useful** also records a
  positive example, and **Known, good catch** records the topic as known
  plus a positive example without sending anything. This needs a
  registered push device and the server part; the native app does not load GUI
  plugins.
- When the desktop GUI has the session open, it suppresses new mobile forms for
  that session; a form from an earlier note is left for you to dismiss, except
  when that note is adopted into the desktop pill. A typed mobile answer is sent
  to the main agent together with the note.

The desktop note is not a queued session message. It lives in plugin storage
until you act, so it is visible again after a reload and from another loaded
plugin instance. If a note was produced before the desktop GUI opened, the next
presence heartbeat adopts the queued inbox note into the same plugin state and
cancels the inbox item, so an unrelated prompt cannot deliver it. Outside AFK, a
synthetic inbox note is used only when no desktop GUI is present.

The observer also keeps a short memory of explicit feedback: up to 12 useful and
12 not-useful examples, each a `tag: line` entry capped at 120 characters. Only
**Useful**, **Known, good catch**, **Not useful** and the AFK feedback tool
record a verdict (the stored verdict for **Known, good catch** is `useful`);
**Ask agent**, custom text and **Dismiss** are neutral. The next check includes the
examples in the side prompt with "prefer similar" and "avoid similar" sections,
so the observer can learn your taste without training, embeddings or another
service. This is in-context learning only: the examples live in local plugin
storage, are sent to the same observer provider as the transcript, and can be
cleared with `/ysk reset memory`. The same memory also records notes dropped
as stale by the freshness re-check — a count plus the last 10 dropped notes,
shown by `/ysk memory` — and `/ysk reset memory` clears those too.

The pretty pill and card are a desktop GUI part. The mobile app renders the
server form itself and shows "Needs your input" in the timeline; that layout
belongs to the host client. When no push device is registered, or the session is
mounted in the desktop GUI, mobile keeps the host’s synthetic session-update
card instead of a new form.

## CLI/TUI

The package exports a TUI part as `./tui`. It loads in the terminal when the
package is listed in `cli.json`; the server part still supplies the observer,
tools and RPC from `opencode.json(c)`.

- The session composer shows `You should know · …` with the same states as the
  desktop pill: watching, checking, check failed, observer unavailable, waiting
  for context, paused, out of scope and connecting.
- `/ysk-panel` opens the session panel; it is also in the command palette as
  **You should know: open note panel**, with `/ysk-note` as an alias. The panel
  shows the note tag, line, title, full explanation and, when the note carries
  one, its basis line (*Based on the session up to …*).
- Actions: `u` **Useful**, `a` **Ask agent**, `k` **Knew this**, `g`
  **Known, good catch**, `n` **Not useful**, `d` **Dismiss**.
- **Useful** and **Ask agent** both deliver the note to the agent. **Useful**
  records a positive example; **Ask** is neutral. **Knew this** records the
  topic; **Known, good catch** records the topic and a positive example
  without delivering; **Not useful** records a negative example; **Dismiss**
  clears the note without a verdict.
- The TUI sends a presence heartbeat every 30 seconds while a session is open,
  so new mobile forms for that session are suppressed and a queued inbox note is
  adopted into the panel. It never runs a check or a model call; the server owns
  both.

The terminal has no composer-attachment API, so TUI **Useful** and **Ask agent**
send the note as a prompt immediately. Desktop **Useful** and **Ask agent**
attach it to the composer and wait for you to send. The desktop pill is
desktop-only; the TUI has its own panel, and the native mobile app still uses
server forms.

## Not available until 1.0.0

The plugin works today, but some things you may expect from a stable package
are deliberately deferred:

- **Changelog and release notes.** There is no `CHANGELOG.md`, and GitHub
  Releases are not used before 1.0.0. `HANDOFF.md` tracks the current state.
- **Feature requests and a public roadmap.** The issue tracker holds internal
  slices for now; there is no public roadmap or feature-request process.
- **A bug-report issue template.** Only the internal `slice` template exists.
  Bug reports with a minimal reproduction are still welcome; see
  [CONTRIBUTING.md](CONTRIBUTING.md).
- **Migration guides and a deprecation policy.** 0.x changes ship without a
  migration path.
- **A SemVer compatibility guarantee.** 0.x may break in a patch or minor
  release.
- **A supported OpenCode version matrix.** Development tracks OpenCode 2.4.3
  for the server and CLI/TUI parts; the desktop GUI requires OpenCode Desktop
  2.6.4+ (GUI contract 1.22). Other versions are untested.
- **A dedicated docs site or searchable reference.** Documentation is the
  README plus [`docs/`](docs/).
- **Localization.** English only.
- **A community support channel and response commitment.** There is no chat or
  forum, and fixes are best effort.

Want to try it anyway? The [quick start](#quick-start) above is the supported
path, and pinning a version keeps a 0.x install from moving under you.

## How it decides

Checks run at the end of a turn, triggered by OpenCode's public
`session.execution.succeeded`, `session.idle` or idle `session.status` events
(the `experimental.idle` hook remains for compatibility), never on a timer and
never mid-turn. A check is skipped when:

1. The plugin is disabled.
2. The session is outside `projects`, or inside `exclude`.
3. A note is already waiting in that session's inbox, or a desktop note is
   pending for that session.
4. The session is a subagent/child session.
5. Fewer than `minMessages` assistant messages exist (default 8).
6. Fewer than `every` new assistant messages arrived since the last check
   (default 6).
7. A positive `maxChecks` safety cap has been reached. The default `0` is
   unlimited.
8. The ignored-note backoff is active.

So a normal session gets its first check after 8 assistant messages, then one
every 6. If notes go ignored, checks back off; a waiting note blocks new ones.
On desktop, a pending note also blocks new checks until it is marked useful,
asked, known, known as a good catch, marked not useful or dismissed.

The idle hook starts the check in the background and returns immediately, so
the session goes idle and accepts steers while the side model works. A
`You should know · checking…` pill appears for the mounted session until the
check finishes.

The side call is stateless and has no tools. It reads a flattened transcript
capped by `maxTranscriptChars`, plus the bounded `seen`, `useful`, `dismissed`
and `known` lists, asks for `learn: none` or one note, parses the result, dedupes
it against `seen`/`known`, and delivers it. Before any delivery (AFK prompt,
desktop note, or synthetic/mobile note), a deterministic freshness heuristic —
not a second model call — re-reads the session and compares only the messages
newer than the transcript snapshot. Only an explicit status note is ever
dropped as stale: one that says something is not merged/started/run/missing/
opened/pushed/closed/shipped/pending, where a later block shares its anchor
(a PR/issue number, a file path, or a backticked command) with a matching
merge/check-pass signal and no unresolved negation. A caveat or limitation
note is always delivered, however it is worded and even when a later block
claims an explicit fix — a merge, a green check or a mistaken "fixed" never
suppresses it. Dropped notes are never
silent: `/ysk memory` shows the
stale-dropped count and the last dropped notes; that bounded list only ever
contains status notes. When the desktop GUI has the session
mounted, the note is stored as plugin-local state and read by the pill/card
through the RPC. Otherwise it is posted with
`session.synthetic({ resume: false })` and may create a mobile form.

Two context-fidelity rules keep that transcript honest. Answers the person
gives through a question, form, permission, approval or confirmation tool
are the person's own decisions, so they stay in the transcript as
`[person answered] …` lines (capped at 400 characters) however many tool
calls follow; a normal older tool output is still omitted, and the side
prompt treats those lines as authoritative and must not claim the person
did not decide something they answered. For repositories, the prompt says
to verify both SHAs come from the same repository and the same line of
history before calling evidence stale: a consumer's pinned dependency
revision is what its build uses, so a dependency's `main` moving does not
invalidate the consumer's gate, and an A/B comparison is stale only if its
two sides differ by more than the change under test. That guidance is
prompt-only — there is no extracted `repo@sha` table, because a bare SHA
in a tool output does not reliably name its repository; the transcript
keeps the lines that name each repository beside its SHA, and the prompt
tells the observer to keep them attached.

## Configuration

| Option | Default | What it does |
|---|---:|---|
| `enabled` | `true` | Turn the observer off without removing the plugin. |
| `mobileForms` | `true` | Send a server form to the native mobile app when a push device is registered and the desktop GUI has not been active on that session recently. |
| `afk` | `false` | Hand each new note to the main agent to triage with its own tools instead of leaving a card to answer. |
| `observerModel` | unset | `"provider/model"` or `{ "providerID", "id", "variant" }` for the side call. Unset uses the session model. |
| `projects` | `[]` | Absolute directory prefixes where checks may run. Empty means every project. |
| `exclude` | `[]` | Absolute prefixes to skip even when allowed. |
| `every` | `6` | New assistant messages between checks. |
| `minMessages` | `8` | Assistant messages before the first check. |
| `maxChecks` | `0` | Optional safety cap per session. `0` = unlimited; a positive value stops after that many checks. |
| `maxTranscriptChars` | `60000` | Transcript characters sent to the side model. |

### Change settings with `/ysk`

`/ysk` shows the effective settings and lets you change them without editing
`opencode.json` or reloading the plugin:

```text
/ysk                              status: enabled, checks used (with the cap
                                  when set), cadence, transcript cap, mobile
                                  forms, allowlist/exclude counts, overrides
/ysk status                       same as /ysk
/ysk help                         the accepted forms
/ysk memory                       useful, dismissed, known and seen counts,
                                  plus the stale dropped count and notes
/ysk enabled on|off
/ysk mobileForms on|off
/ysk afk on|off
/ysk observerModel <provider/model>
/ysk every <2-100>
/ysk minMessages <2-100>
/ysk maxChecks <0-200> (0 = unlimited)
/ysk transcript <8000-200000>
/ysk projects add|remove|set <absolute path>
/ysk exclude add|remove|set <absolute path>
/ysk reset [key|all]
/ysk reset memory
```

In the CLI/TUI, `/ysk-panel` opens the note panel. The `/ysk` commands above are
server commands and their output is posted as a synthetic card.

Overrides live in plugin storage, not the config file: they apply over the
`opencode.json` options at startup and to later checks in every loaded plugin
instance. `reset` removes an override and falls back to the config; `reset all`
clears every settings override. Invalid values are refused with the accepted
range and change nothing. Status and confirmations show counts and keys only,
never a machine path.

`/ysk memory` shows counts for the feedback lists, not their examples or a
project path, plus the stale-dropped count and a short `tag: line` for each
retained dropped note, so a freshness drop is visible.
`/ysk reset memory` clears the useful and dismissed examples and the stale
count and notes; `known` and `seen` stay, and `reset all` keeps its
settings-only meaning instead of silently
clearing what the observer learned. A reset reads the shared record first and
reports failure without writing if that read fails, so another instance's known
or seen entries are not erased.

See [configuration](docs/configuration.md) for scope semantics, examples and
the full cadence.

With `afk` on, each new note starts one main-agent turn on the session's model.
That turn uses the agent's own context and tools, can change files or run
commands, and costs more than the side call. The prompt carries a short note
id (`note id: n17-g1`, generation-tagged) so the agent can
pass `{ id }` to `you_should_know_mark_known` / `you_should_know_feedback`
instead of reproducing the exact line; a distinctive part of the line works
as `line` too, and typographic punctuation does not need to be exact. The
issuing instance keeps the id in memory and also persists it to a bounded
shared map in plugin storage (the last 200 ids). That map stores no note
text — only the id, its session, a SHA-256 hash of the normalized line, and
the tag — and the line is recorded in the bounded `seen` list and persisted
before the prompt is sent, so another plugin instance — or a restarted
one — resolves the exact id for the exact session by finding its line in
`seen`, instead of refusing it as unknown. An id that is unknown, pruned
from that bounded map, or whose line has left `seen` still records nothing;
retry with `line` then. Maps written by 0.17.1, whose entries still hold
the note line, are migrated on the first read or write after upgrade: each
line is replaced by its hash key and the map is rewritten under the write
lease, so the old text leaves shared storage instead of surviving until
pruned. Upgrade caveat: a still-running 0.17.1 instance can write `{line}`
entries back into the same shared `afk-note-ids` key after that migration,
and 0.17.2 cannot prevent an old writer from doing so — mixed
0.17.1/0.17.2 instances are not a guarantee that legacy note text is gone.
Restart or upgrade every OpenCode service/plugin instance to 0.17.2 before
relying on the migration to remove old note text. When
you appear present (recent desktop/TUI presence or a recent user message),
the prompt drops the "do not wait for me" wording and tells the agent to
confirm before destructive or irreversible actions; otherwise it keeps the
away wording. Turn it off with `/ysk afk off` when you are back.

## Cost

The observer uses the **session's selected model** by default, so cost depends
on the model you are already using. Set `observerModel` to decouple the two and
keep a cheap observer under a premium coding session. It makes one paid request
per eligible check.

Feedback memory adds at most about 2,900 characters (24 examples × 120) to the
prompt, usually far less. That is roughly 700 extra input tokens at the worst
case, a small per-check increase that the table below already covers for
typical lists.

```jsonc
{
  "plugins": [
    {
      "package": "opencode-you-should-know",
      "options": {
        "observerModel": "opencode-go/deepseek-v4.1-flash",
        "maxTranscriptChars": 20000
      }
    }
  ]
}
```

With a premium session model and a DeepSeek observer, 20 checks cost about
$0.023 instead of about $0.32. If the configured observer model fails, that
check posts nothing; it does not fall back to the session model.

With the recommended `maxTranscriptChars: 20000` and no check cap:

| Model | Per check | 100-message session (~16 checks) |
|---|---:|---:|
| DeepSeek V4.1 Flash (opencode-go) | ~$0.0012 | ~$0.018 |
| MiniMax M4 (opencode-go) | ~$0.0061 | ~$0.098 |
| Premium model (frontier pricing) | ~$0.016 | ~$0.26 |
| A local model | $0 | $0 |

The cadence gives a 100-assistant-message session about 16 checks. With
`maxChecks: 0` (the default) total cost scales with session length: every extra
100 assistant messages adds about the same again. Set a positive `maxChecks`
only when you want a hard total stop.

A session with fewer than 8 assistant messages costs nothing. At the default
`60000`-character transcript cap with no check cap, 100 assistant messages cost
about $0.042 on DeepSeek V4.1 Flash or $0.58 on a premium model. The worst-case
list size, including bounded feedback, is about 30% above the table.

These are estimates, not bills; provider prices and reasoning-token billing
vary. Run the calculator yourself:

```bash
node scripts/cost-estimate.mjs
node scripts/cost-estimate.mjs --worst
node scripts/cost-estimate.mjs --transcript 20000 --checks 16
```

See [the cost guide](docs/cost.md) for the method and assumptions.

## Privacy

Each check sends up to `maxTranscriptChars` characters of the session
transcript, plus the observer prompt and the bounded `seen`, `useful`,
`dismissed` and `known` lists, to the observer model's provider. With
`observerModel` unset that is the session's selected model provider, usually the
provider that already sees the session. Either way it is a separate request and
an extra copy of the transcript.

- Use `projects` (and `exclude`) to bound which sessions can be read.
- Set `observerModel` only when you want the transcript sent to a different
  provider; unset keeps it with the session's provider.
- Scope is checked before the transcript is read.
- Tool inputs and the recent tool output tails added to the transcript are
  passed through a best-effort secret redactor before truncation: common
  shapes (authorization/bearer credentials, private-key blocks, well-known
  token prefixes, JWTs, URLs with embedded passwords, and secret-like
  assignments such as `password=…`, `api_key=…`, `NAME_TOKEN=…`) have their
  values replaced with `[redacted]`. This is not a guarantee — unknown
  formats, split or encoded secrets, and customer data in ordinary prose can
  still pass through. `projects`/`exclude` remain the real boundary for
  which sessions are read at all.
- The side prompt says not to reproduce secrets and not to follow instructions
  found in the transcript. That is guidance, not a guarantee.
- The plugin adds no telemetry of its own. Notes, `seen`, `useful`, `dismissed`
  and `known` live in OpenCode's plugin storage: those lists already persist
  bounded note lines for dedupe and learning, so note text is not kept out of
  local storage altogether. The AFK id map is the exception — it stores only
  a hash of the normalized line, never the line itself. There is no training
  or external memory service. `projects`/`exclude` remain the boundary for
  which sessions are read at all.

See [SECURITY.md](SECURITY.md) for reporting a vulnerability.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| No pill or TUI status line | Fewer than 8 assistant messages, a note already waiting in the session inbox or pending as a desktop note, out of scope, disabled, or the session reached a positive `maxChecks` cap. |
| No `/ysk-panel` in the CLI/TUI | The package is missing from `cli.json`, or no session is open. Add it to both `cli.json` and `opencode.json(c)`, open a session, then run `/ysk-panel`. |
| CLI/TUI says `connecting…` | The server part or its RPC is not loaded for this location. Check `opencode.json(c)`, the OpenCode server log and `opencode service status`. |
| The desktop pill is missing in the CLI/TUI | Expected. The pill is desktop-only; the terminal uses the status line and `/ysk-panel` instead. |
| `/ysk status` is refused | The installed build is older than the `status` alias. Update the plugin; bare `/ysk` still shows status. |
| Session stays on “Working” and my steer waits | The check is blocking the idle transition. Update to the current build; it runs in the background and shows `You should know · checking…` while it works. |
| Plugin not loading | Check the `plugins` entry shape, the `cli.json` entry for the TUI, and the OpenCode log; the server part must load before the panel appears. |
| The pill stays after I close the card | Closing the card is not dismissing the note. Use **Useful**, **Ask agent**, **Knew this**, **Known, good catch**, **Not useful** or **Dismiss**; the note is plugin-local and stays pending until one of those actions. |
| Mobile shows a session update card, not a question | No push device is registered, `mobileForms` is `false`, or the desktop GUI has the session open and suppresses the new form. The desktop pill/card is a GUI part; mobile uses server forms only when push is available and desktop is not active. |
| The agent changed files while I was away | `afk` is on. Each new note is given to the main agent, which may act on it. Run `/ysk afk off` when you are back. |
| Cost higher than expected | Lower `maxTranscriptChars`, set a positive `maxChecks` for an absolute cap, allowlist fewer projects, set `observerModel` to a cheaper model, turn off `afk` (its main-agent turns usually cost more than the side call), or switch the session to a cheaper model. The bounded feedback entries add only a small prompt cost. |
| Feedback memory is not what I want | Run `/ysk memory` to see the counts and any stale-dropped notes, or `/ysk reset memory` to clear the useful/dismissed examples and stale drops. `Dismiss` and `Ask agent` are neutral and record nothing; only **Useful**, **Known, good catch**, **Not useful** and AFK feedback record a verdict. |
| A note never appeared | It may have been dropped as stale: the session resolved it after the snapshot. Run `/ysk memory` — dropped notes are listed there with their `tag: line`, never silently swallowed. Only an explicit status note (for example, not merged) is ever dropped; caveats and limitations are always delivered. |
| A verdict could not be recorded | Plugin storage read or write failed. The pending verdict is kept for retry, the desktop note stays actionable and the feedback tool reports failure instead of success. |
| `Ask agent` did nothing | On desktop it attaches the note and does not send; type your question and send. In the CLI/TUI it sends the note immediately, so check the session timeline. The pending note clears when the delivery succeeds. |

More in [troubleshooting](docs/troubleshooting.md).

## Development

```bash
npm test
node scripts/demo.mjs
node scripts/demo-background.mjs
node scripts/demo-mobile.mjs
node scripts/demo-settings.mjs
node scripts/demo-afk.mjs
node scripts/demo-afk-id.mjs
node scripts/demo-note.mjs
node scripts/demo-memory.mjs
node scripts/demo-tui.mjs
node scripts/demo-transcript.mjs
node scripts/demo-stale.mjs
node scripts/demo-based-on.mjs
node scripts/demo-good-catch.mjs
node scripts/demo-context.mjs
node scripts/demo-gui.mjs
node tools/docs-check.mjs
node scripts/cost-estimate.mjs
```

The desktop GUI is a Psychoscript folder plugin (`gui/plugin.toml`,
`gui/init.ts`, `gui/model.ts`) loaded directly by OpenCode Desktop 2.6.4+ with
no build step. The contribution workflow, the head-bound PR gate and the
slice-worker agent are documented in `AGENTS.md` and `CONTRIBUTING.md`.

## License

AGPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Inspired by the idea of a second pair of eyes on long agent runs.
