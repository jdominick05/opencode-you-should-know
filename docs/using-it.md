# Using it

Checks run at the end of a turn and occasionally surface one note above your
prompt. A check runs in the background, so the session stays idle and keeps
accepting steers while it works.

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

The desktop pill and the CLI/TUI status line share the same states.

| State | What it means |
|---|---|
| `You should know · watching` | Enabled, eligible, AFK off, no pending note, no failure or skip. Desktop shows the green `circle-check` / success tone. Watching means connected and eligible, not proof that a check will succeed. |
| `You should know · watching · AFK` | Enabled, eligible, AFK mode on, no pending note, no failure or skip. Desktop shows a warning icon/tone and `AFK` badge because new notes go straight to the main agent instead of waiting here. |
| `You should know · checking…` | The background check is running; a pending note replaces it. |
| `You should know · connecting…` | The server has not answered a status poll yet; shown with a neutral icon, not as watching. |
| `You should know · paused` | The observer is disabled (`enabled: false` or `/ysk enabled off`). Tools and `/ysk` still work. |
| `You should know · out of scope` | The session is outside `projects` or inside `exclude`; it is not checked. Add the project to `projects` or remove it from `exclude`. |
| `You should know · check failed` | The last completed check failed; the menu shows the last successful check time and the error, with a warning icon and tone. |
| `You should know · observer unavailable` | A check stopped before the side model ran because no usable model was available. A skip state, not green. |
| `You should know · waiting for context` | A check stopped before the side model ran because the transcript was empty. A skip state, not green. |

Skips are not counted as successes.

A failed or timed-out side call is retried once. Each attempt gets the full
timeout (`sideCallTimeoutMs`, default 90s, max 119s); set
`observerFallbackModel` to use a different model, or leave it unset to retry
the same one. A primary success skips the fallback, and only two failed
attempts show `check failed`. It never silently falls back to the session
model.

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
| **Known, good catch** | Records the topic as known plus a positive example (stored verdict `useful`), without attaching the note: the topic is not offered again, but similar styles are preferred. See [Configuration](configuration.md#feedback-memory) for the write order. |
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
characters. Limits and storage rules live in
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

Before a note is delivered, the plugin re-reads messages newer than the
transcript snapshot. If the session already resolved an explicit status note
(for example, 'PR #77 is not merged' after #77 merged), the note is dropped as
stale. Caveats and limitations are always delivered. `/ysk memory` shows the
dropped count and the last 10 dropped notes. See
[How it works](how-it-works.md#a-check-step-by-step) for the exact rule.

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
`"afk": true` when you are stepping away. Toggling AFK with `/ysk afk on|off`
pops a confirmation toast in OpenCode Desktop and CLI/TUI, updates the active
pill/status line to `You should know · watching · AFK` while on, and shows the
AFK state and latest `/ysk` command output in the Desktop status popover and
`/ysk-panel`.

![OpenCode Desktop showing the warning pill "You should know · watching · AFK" above the composer and the status popover with the AFK badge, AFK mode set to "On · main agent", and the "Last /ysk command" confirmation showing "afk on (override)."](assets/desktop-afk-status.png)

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
