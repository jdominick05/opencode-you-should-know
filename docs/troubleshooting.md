# Troubleshooting

## The plugin does not appear to load

- Check the shape of the `plugins` entry. A package uses a string; a local path
  or options use an object with `package` and optional `options`.
- The desktop GUI loads from the global `opencode.json(c)` on OpenCode Desktop
  2.6.4+ (GUI contract 1.22, `gui/plugin.toml`). A project-only config may run
  the server part without the GUI part.
- The CLI/TUI part loads from the global `cli.json` (`$XDG_CONFIG_HOME/opencode/cli.json`).
  The server part still loads from `opencode.json(c)`; a package with both parts
  needs both entries.
- Check the OpenCode log. The server log is usually under
  `~/.local/share/opencode/log/opencode.log`; the desktop app also has a
  renderer log under its application data. The CLI logs `stage=read` and
  `stage=setup` for the `tui.tsx` entry when the TUI part activates.
- Confirm the package is installed and the OpenCode version is 2.4.x or
  compatible. The desktop GUI specifically requires OpenCode Desktop 2.6.4+
  (GUI contract 1.22).

## Older OpenCode Desktop (legacy Electron GUI)

The Psychoscript desktop GUI (`gui/plugin.toml`, contract 1.22) requires
OpenCode Desktop 2.6.4+ and ships in package release 0.18.0. If you are still
on an older Desktop that expects the legacy Electron `.cjs` bundle, pin
`opencode-you-should-know@0.17.2`: 0.17.2 is the last release with the legacy
Electron GUI. Do not update an older Desktop to 0.18.0. A `^0.17.2` range will
not pull 0.18.0.

## The CLI/TUI panel or `/ysk-panel` is missing

The package is probably only in `opencode.json(c)`. Add the same package to
`~/.config/opencode/cli.json` (or `$XDG_CONFIG_HOME/opencode/cli.json`), reload
with `/reload` or restart the CLI, open a session and run `/ysk-panel`. The
command palette entry is **You should know: open note panel**; `/ysk-note` is an
alias. If the palette entry is missing, the TUI part did not activate; check the
CLI log for the `tui.tsx` read/setup entries.

## The CLI/TUI says `connecting…`

The panel is open but no status response has arrived. Confirm the server part is
loaded for this location (`opencode.json(c)`), the plugin version is current and
`opencode service status` is healthy. The TUI calls the RPC with the session's
directory; a session in a different project needs that project's server plugin
loaded. A failed poll keeps the last note visible but stops claiming a live
heartbeat.

## The CLI/TUI note has no actions

Open `/ysk-panel` in the same session. The action keys are only active while the
panel is open and a note is pending: `u` Useful, `a` Ask agent, `k` Knew this,
`g` Known, good catch, `n` Not useful, `d` Dismiss. If the note is already gone,
the panel falls back to
the status line and the action keys do nothing. Use `/ysk-panel` again after the
next note.

## No pill or TUI status line appears

In order:

1. The session has fewer than `minMessages` assistant messages (8 by default).
2. A note is already waiting in that session's inbox, or a desktop note is
   pending for it; dismiss, mark it known or ask it first. The plugin reconciles
   an inbox marker against the real inbox on the next idle, so a missed delivery
   event does not block checks forever.
3. The session is outside `projects`, or inside `exclude`.
4. The plugin is disabled.
5. The session reached a positive `maxChecks` cap. The default is `0`
   (unlimited), so this only happens when you set one; raise it or set `0`.
6. Ignored notes put the session in backoff.
7. The session is a subagent/child session.

The `you_should_know_check` tool can force a check in an in-scope session; it
returns the note or says nothing cleared the bar. In the CLI/TUI the same state
is visible in the composer status line and in `/ysk-panel`; there is no desktop
pill in the terminal.

## `/ysk status` is refused

Older builds treated `status` as an unknown setting. Update the plugin; the
current build accepts `/ysk status` as an alias for bare `/ysk`. When Desktop or
CLI/TUI presence is active, `/ysk` shows a confirmation toast and displays its
output in the Desktop status popover and `/ysk-panel` without queuing a
synthetic message into the session context; clients without Desktop/TUI
presence receive a synthetic card with a descriptive summary.

## The pill stays after I close the card

That is the desktop note contract. The close button hides the card; it does not
dismiss the note. Use **Useful** to attach the note and record a positive
example, **Not useful** to record a negative example and clear it, **Knew this**
to stop offering the topic, **Known, good catch** to stop offering the topic
while keeping a positive example, **Ask agent** to attach it without a verdict
(neutral), or **Dismiss** to clear it neutrally. The pill stays until one of
those actions, across prompts, image pastes and plugin reloads.

## The desktop note disappeared when I sent a prompt

That was the old inbox delivery path. A desktop note is now plugin-local: it is
stored under a shared `desktop-note:<sessionID>` key and read through the RPC,
not queued as a synthetic session message, so a normal prompt cannot deliver or
clear it. Update the plugin and reload the desktop GUI. If the note still
disappears, check the server and renderer logs for `desktop note` and confirm
OpenCode Desktop is 2.6.4+ and loaded `gui/plugin.toml` (contract 1.22) from the
current package.

## A note was queued before I opened the desktop

The presence heartbeat adopts the latest queued plugin note from the session
inbox into the desktop pending store, cancels the inbox item, clears its waiting
marker and cancels its paired mobile form. The note then behaves like any other
desktop note: it survives prompts and is cleared by **Useful**, **Ask agent**,
**Knew this**, **Known, good catch**, **Not useful** or **Dismiss**. If the
inbox cancel fails, the
sticky copy is withdrawn and the next heartbeat retries, so the note is not both
sticky and queued.

## Checks stop after a long session or a compaction

The observer stores the assistant-message count at its last check. Compaction
can shrink the transcript, which would otherwise make the difference negative
and skip every later cadence check. On a shrink the plugin resets the mark to
`0` and runs the next eligible check. The reset only affects this cadence
counter; `seen`, `known` and the session counters are unchanged.

If checks still stop, check whether the session has an inbox item the plugin
believes is waiting. The next idle reads
`GET /api/session/:id/inbox`; if the tracked item is absent, the plugin clears
the waiting marker and continues.

A positive `maxChecks` also stops a session after that many checks. `/ysk`
shows `checks: N / cap` when a cap is set; use `/ysk maxChecks 0` for
unlimited.

## The session stays on “Working” and my steer waits

The check should run in the background after the turn ends. If the session
stays busy for the duration of the side call, the installed build is awaiting
the check inside the idle hook. Update the plugin; the current build returns
from the hook immediately and shows `You should know · checking…` while the
check runs.

If the pill is missing but the session is not blocked, the session may be out
of scope, under the cadence, or already holding a pending note.

## Mobile shows a “Session update” card, not the note form

The pill and popover are a desktop GUI part. On the native mobile app the plugin
uses a server form instead, but only when all of these are true:

1. `mobileForms` is not `false` (the default is `true`).
2. The phone has registered as a push device with this OpenCode service.
3. The session has not had desktop-GUI or CLI/TUI presence in the last 90
   seconds.

Check **Settings → Notifications** (or the app’s push-device screen) and make
sure notifications are enabled for the phone. The plugin checks the local
`/api/experimental/push` endpoint before every note and caches the answer for
about a minute. If there is no device, it intentionally sends no form and the
host keeps the synthetic session-update card. The desktop GUI and the CLI/TUI
send a presence heartbeat about every 30 seconds; presence in the last 90
seconds suppresses a new form, so close the desktop session or the terminal
session (or let the heartbeat lapse) before expecting a phone form for the same
session.

## The mobile form did not go away

The plugin cancels the form when the desktop card is dismissed, marked useful,
marked not useful, marked known or asked, when the inbox note is delivered, when
its queued note is adopted into the desktop pending store as the session mounts,
or when the form is closed on the phone. Presence alone leaves a form for another note
for you to close on the phone. Closing it sends `form.cancelled`, which also
cancels the queued inbox note. A free-text answer is sent to the agent with the
note; an empty answer dismisses the note neutrally.

A desktop note never creates a mobile form, even if desktop presence expires
while it is pending. It stays plugin-local on the desktop for you to answer when
you return.

## Mobile form actions seem slow

The phone talks to the local service, not to the model. `Ask agent` and a typed
custom answer first cancel the queued note, then queue a normal prompt with the
note line, explanation and any custom instruction. The agent answers on its next
turn. Discovery and API calls time out after about eight seconds, and a failure
falls back to the existing desktop and synthetic-note behavior.

## The note did not interrupt the agent

That is intentional by default. On clients without a desktop GUI, notes are
posted with `resume: false` and wait for the next prompt. Use **Ask agent** to
attach the note to the composer, then type your question and send it.

On desktop the note is not a queued session message at all. It is plugin-local
and visible in the pill/card until you ask, mark it known or dismiss it. It still
does not interrupt the agent; **Useful** and **Ask agent** are the only actions
that put it in the composer, and the agent sees it when you send.

In the CLI/TUI, a note produced while the session is open is also plugin-local
and visible in `/ysk-panel`. Useful and Ask send it as a prompt immediately
because the terminal has no composer attachment; that starts a main-agent turn.

With `afk` on, the note is a real prompt and does start a main-agent turn. That
is the delivery mechanism, not an interruption bug.

## AFK mode changed files or ran commands while I was away

That can happen by design. AFK adds one main-agent turn per note and gives it the
session's tools, so the agent may edit files or run commands without asking. It
usually costs more than the side call too. Turn it off with `/ysk afk off` when
you are back; notes created while it is off return to the synthetic note and
mobile form paths.

Notes that were already pending when you enabled AFK are not triaged
retroactively. Answer or dismiss those as before.

While triaging, the main agent is told to call `you_should_know_feedback` with
`useful` after acting or `not_useful` for noise. That records a bounded example
for the next observer prompt; it is not training. Use `/ysk reset memory` if a
triage verdict was wrong.

## AFK is on but I do not see a note card

AFK does not create the synthetic inbox note or the mobile form. It sends the
note as a prompt to the main agent, which should triage it in that turn. Look at
the session transcript for the note line. If the prompt could not be sent, the
plugin falls back to the normal synthetic note/form path, so check the log for
`AFK delivery failed`.

## Legacy note text is still in shared storage after the 0.17.2 upgrade

0.17.2 sanitizes legacy `{line}` entries in the shared `afk-note-ids` map on
read/write and migrates them to hash-only entries. A still-running 0.17.1
instance can write `{line}` entries back into the same shared key after that
migration, and 0.17.2 cannot prevent an old writer from doing so. Mixed
0.17.1/0.17.2 instances therefore do not guarantee that legacy note text is
gone. Restart or upgrade every OpenCode service/plugin instance to 0.17.2
before relying on the migration to remove old note text.

## `Ask agent` appears to do nothing

It attaches the note as a composer note; it does not send the prompt. Type your
question and press send. The attached note and your question go together.

On desktop, **Ask agent** also clears the pending plugin note, so the pill goes
away immediately. The composer copy is the only delivery, and the agent sees it
when you send. In the CLI/TUI, **Ask agent** asks for an optional question and
sends the note immediately; look at the session timeline, not the composer.

## Cost is higher than expected

- The observer uses the session’s selected model by default; a premium model
  costs more. Set `observerModel` to a cheaper model for the observer only.
- Lower `maxTranscriptChars` first.
- With `maxChecks: 0` (the default) there is no total cap, so cost scales with
  session length. Set a positive `maxChecks` for an absolute stop.
- Allowlist fewer projects.
- Raise `every` or `minMessages`.
- Set `enabled: false` when you do not want it.
- Turn off `afk`; each note then costs only the side call instead of a
  main-agent triage turn.
- Feedback memory is bounded and small (at most about 2,900 characters), but
  `/ysk reset memory` removes even that if you want the absolute minimum prompt.
- Run `node scripts/cost-estimate.mjs` with your transcript cap and expected
  checks. At the default cadence, checks are about
  `1 + floor((assistant messages - 8) / 6)`.

## Feedback memory is not what I want

The observer keeps up to 12 useful and 12 dismissed examples, each `tag: line`
capped at 120 characters. `/ysk memory` shows counts for those lists, plus the
stale-dropped count and notes. `/ysk reset memory`
clears the feedback entries and the stale drops; `known` and `seen` stay, and `/ysk reset all`
remains settings-only. **Ask agent**, custom mobile text and **Dismiss** are
neutral and record nothing, so asking for an explanation or clearing a note does
not teach the observer. Only **Useful**, **Known, good catch**, **Not useful**
and the AFK feedback tool (`useful`, `not_useful`, `known_useful`) record a
verdict.

## A note never appeared

It may have been dropped as stale: the session resolved it after the
transcript snapshot and before delivery. Drops are visible — run
`/ysk memory` to see the stale-dropped count and the last dropped notes with
their `tag: line`. The check is a deterministic heuristic (no extra model
call): only an explicit status note — one that claimed a missing status
(not merged, never started, is missing, and similar) — is ever dropped,
and only when a later block shares its anchor with a matching signal and
no unresolved wording. A caveat or limitation note is always delivered,
even when a later block claims an explicit fix, however the caveat is
worded; the bounded dropped list therefore only ever contains status notes.

## A verdict could not be recorded

Explicit **Useful**/**Known, good catch**/**Not useful** and the AFK feedback
tool acknowledge only after the state read-merge-write succeeds. If plugin
storage is temporarily unavailable, the pending mutation is kept for retry, the
desktop note is left pending and the composer still has the delivery copy, so
you can act again; the tool reports failure instead of claiming the verdict was
recorded. A neutral **Dismiss**/**Ask agent** clears the note without needing a
feedback write.

`/ysk reset memory` also reads the shared state before writing. If that read
fails it reports `Memory could not be cleared; nothing changed.` and leaves the
stored feedback, known and seen entries untouched.

## The same topic keeps appearing

The dedupe key ignores case, whitespace and trailing sentence punctuation, but
`seen` is bounded to 50 notes. Very old topics can return. Use `Knew this` to
add a topic to `known`; the observer is told not to offer it again. Feedback
memory biases future notes but does not replace the `seen`/`known` dedupe.

## The note is too long or too short

The parser caps the learn line at 240 characters and the explanation at 4000.
The side model is asked for one or two sentences and a short explanation. If a
model frequently ignores that, switch the session to a model that follows
format instructions better.

## npm install says 404

Check the package name and version:

```bash
npm view opencode-you-should-know version
```

If the registry does not have the version, install from a clone and point
`plugins` at the absolute directory. The desktop GUI is a Psychoscript folder
plugin loaded directly from `gui/plugin.toml`, so no build is needed to use it.

## A token or private path was exposed

Revoke the credential first, then remove it from the transcript, issue or log
you control. The plugin’s privacy scan checks the repository tree and refs, but
it cannot edit a conversation. See [SECURITY.md](../SECURITY.md).
