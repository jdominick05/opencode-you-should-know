# How it works

## Parts

| Part | File | Job |
|---|---|---|
| Server | `index.ts`, `lib.js` | Hooks, scope, cadence, side call, parsing, storage, tools |
| Mobile bridge | `mobile.js` | Local service discovery, push-device check, server forms |
| RPC | `rpc.ts` | `status`, `dismiss`, `markKnown` and `presence` bridge for the desktop GUI |
| Desktop GUI | `gui.tsx`, `dist/gui-experimental.cjs` | Composer pill and popover card |
| Demo | `scripts/demo.mjs` | Parse → format → synthetic → scope round trip |
| Mobile demo | `scripts/demo-mobile.mjs` | Discover → push check → form → reply → cancel |
| AFK demo | `scripts/demo-afk.mjs` | `/ysk afk on` → prompt → mark known → reset |
| Desktop note demo | `scripts/demo-note.mjs` | Presence → plugin note → prompt → ask/dismiss |
| Cost | `scripts/cost-estimate.mjs` | Rate table and calculator |

The desktop GUI is a prebuilt CommonJS bundle because OpenCode Desktop loads a
single GUI file. Rebuild it with `npm run build:gui`.

## A check, step by step

1. A session finishes a turn and OpenCode fires `experimental.idle`. The hook
   schedules the check and returns, so the session goes idle and accepts
   steers.
2. The background check skips the session if it is disabled, is a subagent, is
   outside the project allowlist, is under the cadence, has reached a positive
   `maxChecks` safety cap, has a pending desktop note, or is in ignored-note
   backoff. A waiting inbox note is
   reconciled against the real inbox first: if the tracked item is gone, the
   stale marker is cleared and the check continues.
3. It reads the session context and flattens it into a transcript, keeping the
   opening task and the most recent work up to `maxTranscriptChars`.
4. It calls `experimental.generate.text` with the observer prompt, the
   `seen`/`known` lists and the transcript. The call is stateless and has no
   tools.
5. It parses the answer:
   - `learn: none` → nothing.
   - `learn: …` / `tag: …` / `explain: …` → one note.
6. It dedupes the note against `seen` and `known` (case, whitespace and trailing
   punctuation are ignored).
7. With `afk` on, this step is replaced: the plugin sends one prompt to the
   session with the note and triage instructions, records the line in `seen`,
   and returns. The main agent uses its own model, context and tools; no
   synthetic item, mobile form, waiting marker or desktop note is created. If
   that prompt fails, the check falls through to the synthetic-note path so the
   note is not lost.
8. Otherwise, if the session has had desktop presence in the last 90 seconds,
   the line is recorded in `seen` and the note is stored under the session's
   shared `desktop-note:` key. The check returns without creating a synthetic
   item, a waiting marker or a mobile form. The desktop GUI polls `status` and
   reads the note from there. If a plugin note was already queued in the inbox
   before the GUI mounted, presence adopts the latest one into the same store,
   cancels the inbox item, clears its waiting marker and cancels its paired
   mobile form. If the inbox cancel fails, the sticky copy is withdrawn and the
   next heartbeat retries, so the note is not both sticky and queued.
9. Without desktop presence, it posts the note as a synthetic message with
   `resume: false` and stores its structured metadata on the item. If
   `mobileForms` is on, it discovers the local service, checks for a registered
   push device (cached for about 60 seconds), and creates one `question` form in
   the same session. No device means no form.
10. A form reply is mapped without trusting the text: `ask` cancels the inbox
    note and prompts the agent, `know` records the line in `known`, and every
    other answer is a dismiss. `form.cancelled` and inbox delivery/cancellation
    cancel the counterpart, so the desktop card and the phone card cannot drift.

Context compaction can make the stored transcript shorter than the persisted
`lastAssistant` mark. When that happens the observer resets the mark to `0`
before applying the cadence, so a shrunk context does not leave a negative
difference that blocks every later check. Form answers and cancellations clear
the local waiting marker before any HTTP cancel, so an unavailable form API
cannot reintroduce the stall.

## Why `resume: false`

A normal synthetic message wakes the session and can start a model turn. In the
default mode the observer must not interrupt the agent. `resume: false` leaves
the note in the session inbox until the next real prompt, a dismissal, or a
“knew this” action.

A desktop note is not a session message at all. It is plugin-local state read by
the GUI through the RPC, so an unrelated prompt, an image paste or a reload
cannot deliver or clear it. Only **Ask agent** copies it into the composer;
**Knew this** and **Dismiss** clear it, and **Ask** clears it when the composer
copy is made. Closing the card hides the card, not the note.

With `afk` on, this is intentionally different: the note is a real prompt, so it
starts one main-agent turn. That turn is the delivery and the triage.

## The checking pill

The idle hook does not wait for the side model. It starts the check and returns
immediately. The desktop GUI polls `you_should_know.status` for the mounted
session and shows `You should know · checking…` while the check is in flight.
The same response carries an optional pending `note`.

That poll is a local RPC; it is not a model call. A pending note replaces the
checking pill and stays after the check finishes, across prompts and reloads.
If the host's “Working” spinner stays on while a check runs, the plugin is
blocking the idle transition and should be updated.

## The note contract

The side model is asked for exactly one of:

```text
learn: none
```

or:

```text
learn: <one or two sentences>
tag: <You should know | Heads up>
explain:
**<short title>**
<plain-language explanation>
```

The parser accepts inline labels, wrapped learn lines and fenced code, adds
sentence punctuation, caps the line at 240 characters and the explanation at
4000, and rejects empty or unparsable output.

## Storage

The plugin uses OpenCode's plugin-scoped storage:

- `seen`: the last 50 offered notes, used for dedupe.
- `known`: the last 50 topics the person marked as known.
- `sessions`: per-session counters (`lastAssistant`, `checks`, `ignored`,
  `skip`, `lastCheckAt`), pruned to the most recent 200.
- `desktop-note:<sessionID>`: the pending desktop note `{ note, at }`. It is one
  key per session and is shared by every plugin instance, so the note survives a
  reload and a second instance sees it. `status` reads it, `dismiss` removes it
  only when the displayed line matches, and `markKnown` removes it when the line
  matches.
- `presence:<sessionID>`: the last desktop heartbeat, live for 90 seconds.
- `form:<formID>`: the stored mobile form used to reconcile replies and cancels.

There is no separate database. Removing the plugin entry stops new checks; the
stored state is only read when the plugin loads again.

## Scope

Scope is checked against the session's directory **before** the transcript is
read. A global install still receives idle events for every session, but an
out-of-scope session stops after the cheap session lookup. The
`you_should_know_check` tool returns the same message instead of running a
check.

## Desktop and mobile

- **Desktop:** the GUI renders the native pill and card. While the session is
  mounted it sends a presence heartbeat; a note produced then is stored as
  plugin-local state and stays pending until **Ask agent**, **Knew this** or
  **Dismiss**. A note queued before the GUI mounted is adopted into that state
  and removed from the inbox on the next heartbeat.
- **Native mobile with a push device:** `mobile.js` discovers the local service
  from its registration file and creates a server form. The phone shows the
  field title (the note tag), the field description (the note line) and the
  three choices, with a close button for dismiss.
- **Native mobile without a push device:** no form is created; the host renders
  the synthetic message as a session update card. The plugin cannot restyle
  that view.
- **Other clients:** they do not load the GUI part; the host renders the
  synthetic message. Server forms may appear where the client supports them.

The mobile bridge never uses the plugin RPC; the native app cannot call it. It
reads `service-<channel>.json` and then `service.json` from the OpenCode state
directory, calls the local HTTP API with Basic auth as `opencode`, and drops the
password from every log and error.

## Limits

- The side call has no tools and does not edit files or run commands.
- AFK mode is the exception: it adds one main-agent turn per note, and that turn
  has the session's tools and can change files or run commands while the person
  is away.
- It is a single stateless request, not a forked session with prompt caching.
- It uses the session's current model unless `observerModel` selects a separate
  model for the side call.
- It checks at idle, so a long single-turn loop waits until the turn ends.
- There is no total check cap by default: `maxChecks: 0` is unlimited, so total
  spend grows with session length. A positive `maxChecks` is an optional hard
  stop. The per-check transcript cap and cadence remain the token controls.
- The note is capped by the parser, not by a separate severity model.
