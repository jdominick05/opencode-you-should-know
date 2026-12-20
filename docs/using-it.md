# Using it

Once the plugin is loaded, the observer checks at the end of a turn and
occasionally surfaces one note above your prompt. It never runs mid-turn, never
interrupts the running agent, and a check runs in the background so the session
stays idle and keeps accepting steers.

## Where the note appears

- **OpenCode Desktop:** a composer pill (`You should know · …` or
  `Heads up · …`) opens a card with the note line, a plain-language
  explanation, its basis when available, and the actions below. The pill and
  card are a desktop GUI part (OpenCode Desktop 2.6.4+, GUI contract 1.22).
- **CLI/TUI:** a `You should know · …` status line above the composer and the
  `/ysk-panel` note panel. See [CLI/TUI](cli-tui.md).
- **Native mobile app:** a server question form when a push device is
  registered. See [Mobile forms](#mobile-forms).

The native mobile app has no plugin pill slot; the desktop pill is
desktop-only.

## Status states

The desktop pill and the CLI/TUI status line share the same states. Watching is
honest: it is shown only when the observer is reachable, enabled, eligible, not
checking, and has no recorded failure or skip.

| State | What it means |
|---|---|
| `You should know · watching` | The observer is enabled and the session is eligible, with no pending note, failure or skip. Desktop shows a green `circle-check`/`success` tone (contract 1.22 has no CSS pulse, so the old pulsing dot is a static capsule icon/tone). Watching means connected and eligible, not proof that checks succeed. |
| `You should know · checking…` | The background check is running; a pending note replaces it. |
| `You should know · connecting…` | The server has not answered a status poll; a static gray dot, not a false heartbeat. |
| `You should know · paused` | The observer is disabled (`enabled: false` or `/ysk enabled off`). Tools and `/ysk` still work. |
| `You should know · out of scope` | The session is outside `projects` or inside `exclude`; it is not checked. Add the project to `projects` or remove it from `exclude`. |
| `You should know · check failed` | The last completed check failed; the menu shows the last successful check time and the error, with a static amber dot. |
| `You should know · observer unavailable` | A check stopped before the side model ran because no usable model was available. This is a skip, not green. |
| `You should know · waiting for context` | A check stopped before the side model ran because the transcript was empty. This is a skip, not green. |

A check that stops before the side model runs does not count as a success.
Watching is only shown when the latest recorded outcome is not a skip or
failure; skipped and not-configured states are distinct from watching.

A failed or timed-out side call is retried once. Each attempt gets the full
`sideCallTimeoutMs` (default `90000`, bounded to `10..119000`; never `180000`).
After a primary timeout or failure, the check lease is released and reacquired
so the fallback gets its own full budget. Set `observerFallbackModel` to use a
different model, or leave it unset to retry the primary model. A primary
success skips the fallback, and only two failed attempts show `check failed`.
It never silently falls back to the session model.

## Actions

Each card or form offers the same six actions. Only **Useful**, **Ask agent**,
**Knew this**, **Known, good catch**, **Not useful** and **Dismiss** act on the
note; closing the card or dismissing the menu is not a verdict and leaves a
desktop note pending.

| Action | Effect |
|---|---|
| **Useful** | Attaches the note to your prompt like **Ask agent** (desktop), then records a positive example (`useful`). On desktop you add your question and send; the agent sees the note when you send. In the CLI/TUI and mobile form the note is sent to the agent immediately. |
| **Ask agent** | Attaches the note to your prompt; you add your question and send. Asking is neutral and records no feedback because you may be asking the agent to verify a suspect note. Desktop attaches and waits; CLI/TUI and mobile send the note to the agent. |
| **Knew this** | Records only `known` so the topic is not offered again, and removes earlier feedback for the topic from both feedback views. It does not attach or deliver the note. |
| **Known, good catch** | Records `known` plus a positive example without attaching the note: the topic is not offered again, but the catch was still worth making so similar styles are preferred. The stored verdict is `useful`. It is failure-safe in both steps: it records `useful` first, so a failed useful write leaves prior feedback and `known` unchanged with the note pending; it then marks `known` preserving that just-recorded entry (older feedback for the line is still removed and `seen` is still cleared), so a failed known write leaves the useful entry stored, `known` unset and the note pending. A retry converges to `known` + `useful`; the cross-instance merge keeps the deliberately kept entry alongside `known`, and a later plain **Knew this** still removes it. |
| **Not useful** | Removes the note and records a negative example (`not_useful` / `dismissed`). |
| **Dismiss** | Removes the note neutrally without marking it bad and records nothing. |

**Ask agent**, custom mobile text and **Dismiss** are neutral. **Useful**,
**Known, good catch**, **Not useful** and the AFK feedback tool are the actions
that record a verdict.

## Basis line

When the transcript snapshot had a timestamp, the note shows its basis —
*Based on the session up to …* — in the card, the synthetic note, the AFK
prompt, the CLI/TUI panel and the mobile form description, and in the note copy
**Useful** and **Ask agent** deliver. A note built from a snapshot with no
message timestamp shows no basis line; it is never invented.

## Desktop note persistence

On desktop the note is plugin-local state (`desktop-note:<sessionID>`), not a
queued session message. It stays pending until you choose **Useful**, **Ask
agent**, **Knew this**, **Known, good catch**, **Not useful** or **Dismiss**.
Sending an unrelated prompt, pasting an image or reloading the plugin does not
deliver or clear it; only **Useful** and **Ask agent** put it into the
composer, and the agent sees it when you send. The note is visible again after
a reload and from another loaded plugin instance, and it does not interrupt the
running agent.

If a note was produced before the desktop GUI opened, the next presence
heartbeat adopts the queued inbox note into the same plugin state and cancels
the inbox item, so an unrelated prompt cannot deliver it. Outside AFK, a
synthetic inbox note is used only when no desktop GUI is present. A note that
was already queued in the inbox before the GUI mounted is adopted and removed
from the inbox on the next heartbeat; an existing mobile form for it is
cancelled as well.

## Feedback memory

The observer keeps a short, bounded memory of explicit feedback: up to 12
useful and 12 not-useful examples, each a `tag: line` entry capped at 120
characters. Endpoints and purge rules live in
[Configuration](configuration.md#feedback-memory).

- Only **Useful**, **Known, good catch**, **Not useful** and the AFK feedback
  tool record a verdict (the stored verdict for **Known, good catch** is
  `useful`); **Ask agent**, custom mobile text and **Dismiss** are neutral.
- The next check includes the examples in the side prompt under "prefer
  similar" and "avoid similar" sections, so the observer can learn your taste.
- This is in-context learning only: no training, embeddings, vector store or
  external memory service. The examples live in local plugin storage and are
  sent to the same observer provider as the transcript.
- `/ysk memory` shows counts for useful, dismissed, known and seen, plus the
  stale-dropped count and a short `tag: line` for each retained dropped note
  (the last 10). It never prints the feedback examples themselves or a project
  path.
- `/ysk reset memory` clears the useful and not-useful examples and the stale
  count and notes; `known` and `seen` stay, and `/ysk reset all` remains
  settings-only. A reset reads the shared record first and reports failure
  without writing if that read fails, so another instance's `known`/`seen`
  entries are not erased.
- A verdict whose storage write fails is kept pending for retry, the desktop
  note stays actionable and the feedback tool reports failure instead of
  success.

## Freshness drops

Before any delivery (the AFK prompt, a desktop note, or a synthetic/mobile
note), a deterministic freshness re-check re-reads only messages newer than the
transcript snapshot. It is a heuristic, not a second model call, and it never
runs on a timer.

Only an explicit status note is ever dropped as stale: one that says something
is not merged, started, run, missing, opened, pushed, closed, shipped or
pending, where a later block shares its anchor (a PR or issue number, a file
path, or a backticked command) with a matching merge/check-pass/fix signal and
no unresolved negation. A caveat or limitation note is always delivered,
however it is worded and even when a later block claims an explicit fix — a
merge, a green check or a mistaken "fixed" never suppresses it. When in doubt
the note is delivered.

Drops are never silent: `/ysk memory` shows the stale-dropped count and the
last 10 dropped notes as `tag: line` entries. That bounded list only ever
contains status notes.

## Mobile forms

The native mobile app cannot load GUI plugins, but it renders server question
forms and notifications. With `mobileForms` at its default `true` and a
registered push device, the same note arrives on the phone as a server form:

- the header is the note tag (`You should know` or `Heads up`), and the
  description is the note line plus the basis line when the note carries one;
- the choices are **Useful**, **Ask agent**, **Knew this**, **Known, good
  catch**, **Not useful** and **Dismiss**, plus a free-text answer;
- **Useful** and **Ask agent** send the note to the main agent; **Useful** also
  records a positive example, and **Known, good catch** records the topic as
  known plus a positive example without sending anything;
- a typed custom answer is sent to the main agent together with the note as an
  **Ask agent** instruction; an empty answer is treated as a neutral
  **Dismiss**;
- the app shows "Needs your input" in the timeline; the form layout belongs to
  the host client.

This needs a registered push device and the server part. The bridge checks for
push devices before creating a form (cached for about a minute). Without a
registered push device, the plugin sends nothing extra and mobile keeps the
host's synthetic session-update card instead of a new form. Set
`"mobileForms": false` to skip server forms.

The desktop GUI sends a presence heartbeat while a session is mounted. When
the desktop GUI has the session open (recent desktop presence), it suppresses
new mobile forms for that session; a form from an earlier note is left for you
to dismiss, except when that note is adopted into the desktop pill and its
form is cancelled. A typed mobile answer is sent to the main agent together
with the note. Dismissing the desktop card, delivering the inbox note or
closing the form on the phone cancels the other side; answering the form
settles both. See [Configuration](configuration.md#mobile-forms) for the full
presence and reconciliation rules.

## AFK mode

`afk` is a global setting, off by default. Turn it on with `/ysk afk on` or
`"afk": true` when you are stepping away.

While it is on, each new note is handed to the main agent of that session
instead of leaving a card or mobile form to answer. The main agent gets one
turn with its own model, session context and tools, receives the note id along
with the note, and is told to act on an actionable note now and then call
`you_should_know_feedback` with `useful`, or call
`you_should_know_mark_known` for a topic you already know, or
`you_should_know_feedback` with `not_useful` for noise. `observerModel` still
applies only to the observer's separate side call; AFK never changes the main
agent's model.

> **Warning:** AFK adds one main-agent turn per note, usually on the session's
> more expensive model, and the agent can edit files or run commands without
> asking. No synthetic note, mobile form, waiting marker or desktop note is
> created for that note. Turn it off with `/ysk afk off` when you are back.

AFK affects notes created while it is on; notes already pending when you turn
it on are not triaged retroactively. The line is still recorded in `seen` so it
is not offered again, and if the prompt cannot be sent the plugin falls back to
the normal synthetic note and mobile form so the note is not lost. The prompt
adapts to presence: when you appear present, the agent is told to confirm
before destructive or irreversible actions. See
[AFK mode](configuration.md#afk-mode) for the prompt, id resolution and storage
details.
