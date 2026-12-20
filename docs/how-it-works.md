# How it works

## Parts

| Part | File | Job |
|---|---|---|
| Server | `index.ts`, `lib.js` | Hooks, scope, cadence, side call, parsing, storage, tools |
| Mobile bridge | `mobile.js` | Local service discovery, push-device check, server forms |
| RPC | `rpc.ts` | `status` (checking, enabled, eligible, afk, outcome counters/timestamps, optional `lastCommand` and optional `note`), `dismiss` (with optional useful/not-useful/known_useful verdict), `markKnown` and `presence` bridge for the desktop GUI and the CLI/TUI |
| Desktop GUI | `gui/plugin.toml`, `gui/init.ts`, `gui/model.ts` | Psychoscript composer pill and popover card |
| CLI/TUI | `tui.tsx`, `tui-model.js` | Status line, `/ysk-panel` note panel, actions and presence in the terminal |
| Demo | `scripts/demo.mjs` | Parse → format → synthetic → scope round trip |
| Mobile demo | `scripts/demo-mobile.mjs` | Discover → push check → form → reply → cancel |
| AFK demo | `scripts/demo-afk.mjs` | `/ysk afk on` → prompt → mark known → reset |
| AFK id demo | `scripts/demo-afk-id.mjs` | Note id in prompt → `seen` persisted before the prompt → mark-known/feedback by id (hash-only id map, resolved via `seen`) → line fallback → unknown/pruned/seen-evicted id refused → restart and cross-instance resolution → legacy 0.17.1 map migration (line dropped, key kept) → present/away wording |
| Desktop note demo | `scripts/demo-note.mjs` | Presence → plugin note → prompt → ask/dismiss |
| Memory demo | `scripts/demo-memory.mjs` | Feedback tool → useful/dismissed prompt → `/ysk memory` → reset |
| CLI/TUI demo | `scripts/demo-tui.mjs` | Status map → note view → six action sequences → failed delivery |
| Transcript demo | `scripts/demo-transcript.mjs` | Tool output tail → input budgets → message caps → prompt guidance |
| Stale demo | `scripts/demo-stale.mjs` | Fresh delivered → status dropped → still-open delivered → caveat delivered on merge and on fix → memory/reset |
| Based-on demo | `scripts/demo-based-on.mjs` | Snapshot timestamp → synthetic note and metadata → AFK prompt → no-timestamp note with no basis |
| Good-catch demo | `scripts/demo-good-catch.mjs` | Older verdict → known_useful (known + useful coexist) → plain known differs → prompt views → `/ysk memory` |
| Context demo | `scripts/demo-context.mjs` | Person answer after 10 more tool calls → old normal output omitted → consumer pin vs dependency main keep their repos → prompt guidance |
| GUI demo | `scripts/demo-gui.mjs` | Manifest + exports + compatibility docs → pill states → RPC response shape → note attachment → action sequences → stale poll protection |
| Cost | `scripts/cost-estimate.mjs` | Rate table and calculator |

The desktop GUI is a Psychoscript folder plugin (`gui/plugin.toml`,
`gui/init.ts`, `gui/model.ts`) targeting contract 1.22. OpenCode Desktop 2.6.4+
loads the folder directly with no build step. Package release 0.18.0 is the
minimum release with this GUI; 0.17.2 is the last release with the legacy
Electron `.cjs` bundle, so older Desktop users must pin
`opencode-you-should-know@0.17.2` and must not update to 0.18.0. There is no
dual-host mode: `exports["./gui-experimental"]` points at `gui/plugin.toml`.

## A check, step by step

1. A session finishes a turn and OpenCode emits a public
   `session.execution.succeeded`, `session.idle` or idle `session.status` event
   (the `experimental.idle` hook remains for compatibility). The trigger
   schedules the check and returns, so the session goes idle and accepts
   steers.
2. The background check skips the session if it is disabled, is a subagent, is
   outside the project allowlist, is under the cadence, has reached a positive
   `maxChecks` safety cap, has a pending desktop note, or is in ignored-note
   backoff. A waiting inbox note is
   reconciled against the real inbox first: if the tracked item is gone, the
   stale marker is cleared and the check continues.
3. It reads the session context and flattens it into a transcript (see
   "Transcript fidelity" below), keeping the opening task and the most recent
   work up to `maxTranscriptChars`. The snapshot's newest message timestamp
   (`snapshotBasedOnAt` in `lib.js`), when the host recorded one, is captured
   here as the basis of any note from this snapshot; when no message carries
   a timestamp the basis is omitted, never invented.
4. It calls `experimental.generate.text` with the observer prompt, the bounded
   `seen`/`known` lists, the `useful`/`dismissed` examples and the transcript.
   The call is stateless and has no tools. Up to two sequential attempts are
   allowed at the full `sideCallTimeoutMs` each (maximum 119s). After a primary
   failure, the check lease is released and reacquired before the fallback;
   `observerFallbackModel` can select a different fallback model, otherwise the
   primary model is retried. A primary success skips the fallback.
5. It parses the answer:
   - `learn: none` → nothing.
   - `learn: …` / `tag: …` / `explain: …` → one note.
6. It dedupes the note against `seen` and `known` (case, whitespace and trailing
   punctuation are ignored). A parsed note gains the optional `basedOnAt`
   basis from step 3, and every delivery path shows it: the synthetic note,
   the AFK prompt, the desktop card, the CLI/TUI panel and the mobile form
   description.
7. Freshness re-check, a deterministic heuristic and not a second model call:
   the side call captures the messages it built the transcript from, and the
   check now re-reads the session context and compares only the newer
   messages. `noteLooksResolved` in `lib.js` returns true only for an
   explicit status note (`noteIsStatusNote`): a note that explicitly says
   something is not merged/started/run/missing/opened/pushed/closed/shipped/
   pending, such as "PR #77 is not merged" or "the verification never
   started". Such a note drops only when it has a concrete anchor (a
   PR/issue reference such as `#77`, a file path such as `lib.js` or
   `tui.tsx`, or a backticked command) and one later block holds that anchor
   with a matching signal (`merged`, `ran`, `started`, `completed`,
   `pushed`, `closed`, `shipped`, `RESULT PASS`, `exit 0`, `green`, or an
   explicit fix) and no clear unresolved negation (`still`, `not fixed`,
   `failed`, `blocked`, `pending`, `never`). Every other note — a caveat or
   limitation, however it is worded — is always delivered, even if a later
   block contains an explicit `fixed`/`resolved`/`addressed` signal: a
   merge, a green check or a mistaken "fixed" does not prove a limitation
   is gone, and best-effort redaction stays best-effort after its PR
   merges. A stale (status) note is delivered
   on no path (no AFK prompt, desktop note, synthetic or mobile note), is not
   added to `seen`, and is recorded instead: a persisted `staleDropped` count
   plus the last 10 `{ line, tag, reason, at }` entries, logged as
   `stale note dropped in <session>` and shown by `/ysk memory`, so a drop is
   visible rather than silent. That bounded list only ever contains status
   notes. Non-status notes, and status notes with no anchor, no later
   messages, or only unrelated later text, always deliver.
8. With `afk` on, this step is replaced: the plugin sends one prompt to the
   session with the note and triage instructions, records the line in `seen`,
   and returns. The main agent uses its own model, context and tools; no
   synthetic item, mobile form, waiting marker or desktop note is created. If
   that prompt fails, the check falls through to the synthetic-note path so the
   note is not lost. The prompt carries a short generation-tagged note id
   (`note id: n17-g1` from the bounded in-memory registry in `lib.js`) and
   tells the agent it may pass that id as `{ id }` to
   `you_should_know_mark_known` / `you_should_know_feedback`, or a distinctive
   part of the line as `line` — typographic punctuation does not need to be
   exact. Resolution checks the issuing instance's in-memory registry first,
   then a bounded persisted map in plugin storage (the last 200 issued ids;
   see "Storage"), then — after refreshing global state — the line in the
   bounded `seen` list whose SHA-256 hash of its normalized form matches the
   map entry's key, using the entry's stored tag. The line is recorded in
   `seen` and global state is persisted before the prompt is sent (and the
   inbox fallback stays correct if the prompt fails) — so any instance can resolve
   the id as soon as the agent can call the tools. A note delivered by one
   instance therefore resolves by id through another instance, and through a
   fresh registry after a restart in the same session, while its line is
   still in `seen`. An id that is unknown or pruned from that bounded map, or
   whose line has left `seen`, is refused with a clear message and records
   nothing; the line fallback covers it. The generation tag plus a registry-wide monotonic sequence
   mean an id from a previous plugin lifetime — or from before a session was
   evicted from the bounded registry — can never alias the new note that
   happens to reuse its sequence number, in memory or in the persisted map:
   both key on the exact generation-tagged id. The wording is presence-aware:
   with recent desktop/TUI presence (the 90-second `presence:` key) or a user
   message in the last few
   minutes (`hasRecentUserMessage`), the "do not wait for me" away wording is
   omitted, the prompt says the person is present, and destructive or
   irreversible actions must be confirmed first; with no recent presence the
   away wording is kept.
9. Otherwise, if the session has had client presence in the last 90 seconds
   (desktop GUI or CLI/TUI), the line is recorded in `seen` and the note is
   stored under the session's shared `desktop-note:` key. The check returns
   without creating a synthetic item, a waiting marker or a mobile form. The
   desktop GUI or the TUI panel polls `status` and reads the note from there. If
   a plugin note was already queued in the inbox before the client mounted,
   presence adopts the latest one into the same store, cancels the inbox item,
   clears its waiting marker and cancels its paired mobile form. If the inbox
   cancel fails, the sticky copy is withdrawn and the next heartbeat retries, so
   the note is not both sticky and queued.
10. Without desktop presence, it posts the note as a synthetic message with
   `resume: false` and stores its structured metadata on the item. If
   `mobileForms` is on, it discovers the local service, checks for a registered
   push device (cached for about 60 seconds), and creates one `question` form in
   the same session. No device means no form.
11. A form reply is mapped without trusting the text: `useful` records a
    positive example, `ask`/custom text prompt the agent without a verdict,
    `know` records the line in `known` (and removes it from both feedback
    views), `known_useful` records a positive example first and then the
    line in `known` preserving it (Known, good catch: the two records
    coexist, so the topic is not offered again but similar styles are
    preferred), `not_useful` records a
    negative example, and `dismiss` or an empty
    answer clears the note without a verdict. `form.cancelled` and inbox
    delivery/cancellation cancel the counterpart, so the desktop card and the
    phone card cannot drift.

Context compaction can make the stored transcript shorter than the persisted
`lastAssistant` mark. When that happens the observer resets the mark to `0`
before applying the cadence, so a shrunk context does not leave a negative
difference that blocks every later check. Form answers and cancellations clear
the local waiting marker before any HTTP cancel, so an unavailable form API
cannot reintroduce the stall.

## Transcript fidelity

`buildTranscript` in `lib.js` keeps text and tool parts in their interleaved
order within an assistant message. For the most recent five tool calls it
also appends a short tail of the tool outcome right after the input line,
marked `[tool <name> output, tail]` (the completed call's `state.output`, or
`state.error` for a failed call), so status lines, exit codes and errors
survive; older tool calls show no output. Person-input tools are the
exception (#121, grouping #120): `isPersonInputTool` in `lib.js` matches only
the exact known names — `question`, `ask`/`ask_user`, `form`, `permission`,
`permission_request`/`request_permission`, `approval`/`request_approval`,
`confirm`/`confirmation` — after taking the final namespace segment and
splitting camelCase/separators (`opencode.question`, `mcp:ask-user`,
`askUser`), so machine-shaped names such as `check_permission` are not
person input (#123), and such a call's output — the person's own
decision — always renders as `[person answered] ...`, head-capped at 400
characters with the usual omission marker, whatever its age. A normal older
tool's output stays omitted, and a person answer is never duplicated as an
output tail. The most recent five tool inputs
get a 3000-character budget; older inputs keep the historic 400-character
budget. Any input truncation is always marked with the exact count,
`[... N chars omitted]`, as is a truncated output tail.

Each rendered message (user, assistant, or a non-plugin synthetic note) is
then capped before joining: the first 1200 characters plus the last 800,
with the same omission marker, and the newest message gets 1800 + 1200. One
long report therefore cannot push every later turn out of the window. Only
afterwards does the global `maxTranscriptChars` head/tail cut apply, with
unchanged semantics: the opening task (up to 15% or 8000 characters) and the
most recent work, joined by `[... middle of session omitted ...]`.

Tool inputs and tool outputs pass through `redactSecrets` in `lib.js`
before any truncation or tail extraction, so a secret at the end of an
output is removed before the 400-character tail is taken. The redactor
replaces the value with `[redacted]` (keeping the key or scheme) for common
shapes: PEM private-key blocks, `Authorization: Bearer|Basic …` headers and
bare bearer/basic credentials, URLs with embedded passwords, JWTs, known
token prefixes (`sk-`, `sk-ant-`, `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`,
`github_pat_`, `xox[baprs]-`, `AKIA…`, `AIza…`, `npm_…`), and secret-like
assignments (`password`, `passwd`, `secret`, `token`, `api_key`/`apikey`,
`access_key`, `private_key`, `client_secret`, including env-style names such
as `NAME_TOKEN=…` and quoted JSON values). It is best-effort only: unknown
formats, secrets split or encoded across lines, and sensitive data in
ordinary prose can still pass through, and the prompt's "never reproduce
secrets" instruction remains guidance rather than enforcement. `projects`/
`exclude` scope — checked before the transcript is read — is the real
boundary.

The side prompt matches the reduced fidelity: a truncated tool input may
contain exactly the step the observer thinks is missing, so it must never
claim work was skipped from a truncated input alone. It also tells the
observer not to raise a risk, gap, or caveat the assistant already explicitly
stated or planned to handle, unless the transcript shows the plan was
dropped, contradicted, or forgotten — and to be able to quote the assistant
line showing that before emitting such a note.

Two further prompt blocks guard the observer's context fidelity (#121):

- **Person decisions are authoritative.** Lines marked `[person answered]`
  are the person's own answers through a question, form, permission,
  approval or confirmation tool. The prompt forbids claiming the person did
  not decide, approve or answer something the transcript shows they answered,
  and forbids contradicting a recorded decision.
- **Repository revisions (#119).** Before calling evidence stale, the
  observer must verify both SHAs are from the same repository and the same
  line of history; a consumer repository's pinned dependency revision is
  what its build uses, so a dependency's `main` moving does not invalidate
  the consumer's gate; and an A/B comparison is stale only if its two sides
  differ by more than the change under test — an absolute number measured
  at another revision is not evidence of staleness by itself.

The repository guidance is prompt-only: there is no extracted
`repo@sha` table. A bare SHA in a tool output (for example a
`git rev-parse` result) does not reliably name its repository on its own —
the `-C <path>`, worktree or `--repo` context lives in a separate input —
so a guessed table could misattribute a SHA, which is worse than none. The
transcript instead preserves the text and tool lines that name the
repository beside each SHA, and the prompt tells the observer to keep each
SHA attached to the repository the transcript names for it.

## Why `resume: false`

A normal synthetic message wakes the session and can start a model turn. In the
default mode the observer must not interrupt the agent. `resume: false` leaves
the note in the session inbox until the next real prompt, a dismissal, or a
“knew this” action.

A desktop note is not a session message at all. It is plugin-local state read by
the GUI through the RPC, so an unrelated prompt, an image paste or a reload
cannot deliver or clear it. **Useful** and **Ask agent** copy the same note into
the composer; **Knew this**, **Known, good catch**, **Not useful** and
**Dismiss** clear it directly, and **Useful**/**Ask** clear it when the composer
copy is made. **Useful** records a positive verdict, **Not useful** records a
negative one, **Knew this** records the topic as known and removes it from
both feedback views, and **Known, good catch** records a positive verdict
first and then the topic as known preserving it, so the topic is not offered
again but the style signal is kept; the note is cleared only after both
writes succeed, so a failed write on either step leaves it pending for a
retry. **Ask**/**Dismiss** are neutral clears with no verdict.
Closing the card hides the card, not the note.

With `afk` on, this is intentionally different: the note is a real prompt, so it
starts one main-agent turn. That turn is the delivery and the triage.

## The composer pill

The desktop GUI (`gui/init.ts`) polls `status` through
`Server.RpcAsync("you-should-know", "status", { sessionID })` for the routed
session every 1.5 seconds and sends `presence` at session start and every 30
seconds. `ServerResponse.json` carries `{ output }` (or `data.output`); a
non-OK response or an invalid payload is treated as unreachable. The response
carries `checking`, `enabled`, `eligible`, `afk`, `failures`, `skips`, the
optional `lastSuccessAt`/`lastErrorAt`/`lastError`, the optional
`lastSkipAt`/`skipReason`, the optional `lastCommand` notice, and an optional
pending `note`, so one poll drives every pill state, command toast and status
menu. Per-session state is keyed by `props.sessionId`. In priority order:

| State | Pill |
|---|---|
| a note is pending | the note pill and card (`warning`/`warning` for Heads up, `info` otherwise) |
| a check is in flight | `You should know · checking…`, `info` icon with `accent` tone |
| no status response yet, or the last poll failed | `You should know · connecting…`, neutral `info` icon |
| disabled globally | `You should know · paused`, never "watching", neutral `info` icon |
| the session is a child or outside `projects`/`exclude` | `You should know · out of scope`, neutral `info` icon |
| the last completed check failed | `You should know · check failed`, `warning` icon and `warning` tone |
| the last check had no usable model | `You should know · observer unavailable`, `warning` icon and `warning` tone |
| the last check had an empty transcript | `You should know · waiting for context`, neutral `info` icon |
| enabled, eligible, idle, AFK on and no recorded skip or failure | `You should know · watching · AFK`, `warning` icon with `warning` tone |
| enabled, eligible, idle, AFK off and no recorded skip or failure | `You should know · watching`, `circle-check` icon with `success` tone |

The status pill is persistent, so the person can see the observer is alive
between notes. A session starts unreachable: only a successful status response
turns watching on, and a failed poll turns reachability and checking back off,
so a stopped or restarting server cannot leave a green watching state behind. A
cached note is not cleared by a failed poll; it stays visible because it is the
person's pending item. The status handler mirrors the check's scope guard: a child
session is not eligible, and `inScope` uses the session directory or the plugin
directory against the in-process `projects` and `exclude` options. Adding the
project to `projects` or removing it from `exclude` makes it eligible. A cached
note still stays visible when the session is out of scope, because it is not a
promise that a new check will run.

The session record keeps the last attempt (`lastCheckAt`, `checks`) plus the
outcome (`lastSuccessAt`, optional `lastErrorAt`/`lastError`, consecutive
`failures`, optional `lastSkipAt`/`skipReason`, and consecutive `skips`). A
thrown or timed-out side call records the error and increments `failures`; a
successful call, including a legitimate "learn: none", clears the error and the
skip and resets both counts. A check that stops before generation records a
skip without advancing the success timestamp, clearing a failure, or
incrementing `failures`: an empty transcript is `no-context`, and no usable
model is `no-model`. A newer failure still takes precedence over an older skip;
a skip after a success is shown as skipped until the next attempted check. A
failure never erases the previous success timestamp. The pill is green only
while connected, eligible and not in a known failure or skip state; **watching
requires a real attempted check outcome, and skipped/not-configured states are
distinct**. Watching means the observer is connected and eligible, not that
checks succeed or produce a note. The menu shows the last successful check
time, the last skipped check time, and the last error when failed.

The Psychoscript contract 1.22 pill has no CSS injection or pseudo-element dot:
it renders a `ComposerPillView` with `label`, `icon`, `tone` and `title` and a
`renderMenu` popover. Health is still visible through the icon and tone:
watching uses the `circle-check` icon with `success`; checking uses `accent`;
a failed check or unavailable observer uses the `warning` icon with `warning`;
connecting, paused, out of scope and waiting for context stay neutral; a Heads
up note uses `warning`, and a normal note uses `info`. Watching is only green
when the server answered, the observer is enabled, the session is eligible, no
check is running and no failure or skip is recorded, so there is no false
green state. The old pulsing heartbeat animation is gone because contract 1.22
offers a static capsule icon/tone, not a style hook. The status handler reads the
in-process
`enabled` and scope values, while merging the stored session record on every
1.5-second poll so a failure or recovery recorded by another plugin instance is
visible to the instance serving the GUI. Settings are refreshed at setup, before
every check and after a local `/ysk` change, so a setting changed by another
instance corrects on this instance's next check. The pill is desktop-only; the
native app does not load GUI plugins and has no plugin pill slot, so no synthetic
heartbeat message is sent.

The idle hook does not wait for the side model. It starts the check and returns
immediately. A pending note replaces the checking and watching pills and stays
after the check finishes, across prompts and reloads. That poll is a local RPC;
it is not a model call. If the host's “Working” spinner stays on while a check
runs, the plugin is blocking the idle transition and should be updated.

Clicking the pill opens the host-owned popover filled by `renderMenu`. With a
pending note, the card shows the tag, note line, full Markdown explanation and
optional basis line, plus **Useful**, **Ask agent**, **Knew this**, **Known,
good catch**, **Not useful** and **Dismiss**. **Useful** and **Ask agent**
attach the note with `Composer.AttachNote({ title, text, origin })` and call
`Composer.Focus()`; **Useful** then calls `dismiss` with `verdict: "useful"`,
while **Ask agent** calls `dismiss` with no verdict. **Knew this** calls
`markKnown` (the server clears the desktop note itself), **Known, good catch**
calls `dismiss` with `known_useful`, **Not useful** calls `dismiss` with
`not_useful`, and **Dismiss** calls `dismiss` with no verdict. On success the
local note clears and the action bumps a generation so an in-flight status
response cannot put it back; on an attach or RPC failure the note stays pending
and `Toast.Error` shows the error. Clicking an action or the close button calls
`Popover.Close()`, which closes the host-owned pill popover: the host handles
it as `ClosePopover`, which clears `Overlay::PillMenu` as well as ordinary
plugin popovers. With a pending note, the card shows the tag, note line, full Markdown
explanation, optional basis line, and the six actions (plus an AFK badge when
AFK is on and the latest `/ysk` command output when present so `/ysk status`,
`/ysk memory` and `/ysk help` stay readable without dismissing the note). With
no pending note, the popover shows the status badge, description, AFK mode
indicator, check outcome timestamps/error, and the most recent `/ysk` command
output when present; new `/ysk` command confirmations also pop a Desktop toast
(`Toast.Success`, `Toast.Error`, or `Toast.Info`).

## The CLI/TUI part

The terminal loads the package's `./tui` export when the package is listed in
the global CLI config (`~/.config/opencode/cli.json` or
`$XDG_CONFIG_HOME/opencode/cli.json`). The server part still comes from
`opencode.json(c)`. The TUI part does not import the desktop `gui/` folder,
SolidJS desktop components or a browser; it uses `@opencode/plugin/tui` and the
same `YskRpc` contract as the desktop GUI.

`tui.tsx` registers two slots and one command:

- `session.composer.top` renders the compact status line.
- `session.panel` renders the `/ysk-panel` panel.
- `you-should-know.open` is a palette and slash command (`/ysk-panel`, alias
  `/ysk-note`) that opens the panel in the current session.

The status line and panel reuse `pillFor` from `lib.js`, so the priority and
wording match the desktop pill: a pending note wins, then checking, connecting,
paused, out of scope, check failed, observer unavailable, waiting for context,
and watching. `tui-model.js` maps the RPC fields to those states and is tested
without a terminal.

The panel shows the note tag, line, title (the first bold line of the
explanation), the full explanation and, when the note carries a `basedOnAt`,
the basis line. The action keys are `u` **Useful**, `a`
**Ask agent**, `k` **Knew this**, `g` **Known, good catch**, `n` **Not useful**
and `d` **Dismiss**:

| Action | RPC and prompt sequence | Feedback |
|---|---|---|
| Useful | send the note prompt, then `dismiss` with `useful` | positive |
| Ask agent | ask for an optional question, send the note prompt, then `dismiss` without a verdict | neutral |
| Knew this | `markKnown`, then `dismiss` without a verdict | known |
| Known, good catch | `dismiss` with `known_useful` (the server records `useful` first, then marks known preserving it) | known + positive |
| Not useful | `dismiss` with `not_useful` | negative |
| Dismiss | `dismiss` without a verdict | neutral |

A failed delivery or storage write leaves the note pending so it can be retried.
The terminal has no composer-attachment API, so Useful and Ask send the note as
a prompt immediately and the agent starts a turn. Desktop Useful and Ask attach
the note to the composer and wait for the person to send it.

While a session is open, both TUI components send a presence heartbeat about
every 30 seconds through `YskRpc.presence`. That keeps a note produced during the
session in the shared `desktop-note:<sessionID>` store instead of the synthetic
inbox, adopts a note that was queued before the TUI opened, and suppresses a new
mobile form for that session. The TUI never runs a check or a model call; it only
polls `status` and calls `presence`, `dismiss` or `markKnown`. The desktop pill is
desktop-only; the TUI has its own panel, and the native mobile app still uses
server forms.

`commandText` in `settings.js` accepts both the argument-only form used by the
desktop host and a full `/ysk ...` string from a TUI host. `parseCommand` accepts
`status` as an explicit alias for the bare `/ysk` status form.

## Feedback memory

The observer learns from explicit actions, not from raw transcripts. **Useful**,
**Known, good catch** and AFK acting record a positive verdict; **Not useful**
and AFK noise record a negative one. **Ask agent**, custom mobile text and
**Dismiss** record nothing.
A note is stored once in a bounded feedback entry list with a stable `key`
derived from the full line, a clipped `tag: line` prompt `text`, its `verdict`
and an `at` sequence. The newest `at` wins per key, so a later opposite verdict
moves the topic. The read-merge-write holds a short shared `memory:write` lease,
and only this instance's pending mutations are merged, so a stale snapshot
cannot restore an older, evicted or known-removed entry. The prompt views hold
at most 12 useful and 12 not-useful entries. `markKnown` removes the topic from
both views; **Known, good catch** is the deliberate exception and is
failure-safe in both steps: it records `useful` first, so a failed useful
write leaves prior feedback and `known` unchanged with the note pending, and
then marks known preserving that just-recorded entry (older feedback for the
line is still removed and `seen` is still cleared), so a failed known write
leaves the useful entry stored, `known` unset and the note pending. A retry
re-records the useful entry for the same key (no duplicate) and converges to
known + useful, and the merge keeps the deliberately kept entry alongside
`known` — feedback recorded before a topic became known is otherwise dropped,
feedback kept deliberately at mark-known time coexists. The stored verdict
stays `useful`; there is no separate storage verdict.
Explicit verdicts are acknowledged only after the strict
read-merge-write succeeds: a failed read or write keeps the pending mutation for
a retry, leaves the desktop note actionable, and makes the feedback tool report
failure instead of success.

Each check adds the views to the prompt under "Notes this person found useful
(prefer similar)" and "Notes this person dismissed (avoid similar)". This is
bounded in-context learning: no fine-tuning, embeddings, vector store or
external memory service. The examples live in local plugin storage and are sent
to the observer provider with the rest of the prompt. `/ysk memory` shows counts
for the feedback lists, and additionally the stale-dropped count with a short
`tag: line` for each retained dropped note, so a freshness drop is visible,
never silent. `/ysk reset memory` clears the feedback entries and the stale
count and notes without touching `known`, `seen` or settings. There is a small
per-check token cost, documented in [cost](cost.md).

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

The delivered note may also carry an optional `basedOnAt`: the newest
message timestamp of the transcript snapshot it was based on (#74).
`formatNoteBasis` in `lib.js` renders it as a stable line, *Based on the
session up to `<ISO time>`*, or an empty string when the field is absent or
invalid, so notes produced before this field existed render unchanged. The
line appears in the formatted/synthetic note, the AFK prompt, the desktop
card, the CLI/TUI panel and the mobile form description (and in the note
copy **Useful**/**Ask agent** deliver).

## Storage

The plugin uses OpenCode's plugin-scoped storage:

- `seen`: the last 50 offered notes, used for dedupe.
- `known`: the last 50 topics the person marked as known.
- `feedback`: one bounded entry list of `{ key, text, verdict, at }`; the prompt
  views show up to 12 useful and 12 not-useful examples, each `text` capped at
  120 chars. The full-line `key` drives dedupe, moves and known removal; `at`
  keeps the newest verdict and ordering.
- `staleDropped` (count) and `staleDroppedNotes`: notes dropped by the
  freshness re-check. The count is the total dropped; the notes keep the last
  10 `{ line, tag, reason, at }` entries shown by `/ysk memory`. Both are
  additive fields normalized to `0`/empty when missing from older records,
  merged across instances (a copy loaded before a memory reset cannot
  resurrect the pre-reset count or notes), and cleared by
  `/ysk reset memory` while `known`/`seen` stay.
- `sessions`: per-session counters (`lastAssistant`, `checks`, `ignored`,
  `skip`, `lastCheckAt`) and check outcome (`lastSuccessAt`, optional
  `lastErrorAt`/`lastError`, `failures`, optional `lastSkipAt`/`skipReason`,
  `skips`), pruned to the most recent 200.
- `desktop-note:<sessionID>`: the pending note `{ note, at }` shared by the
  desktop GUI and the CLI/TUI. It is one key per session and is shared by every
  plugin instance, so the note survives a reload and a second instance sees it.
  `status` reads it, `dismiss` removes it only when the displayed line matches,
  and `markKnown` removes it when the line matches. The stored note may carry
  the optional `basedOnAt` basis; records written before it existed load
  without it.
- `presence:<sessionID>`: the last desktop-GUI or CLI/TUI heartbeat, live for
  90 seconds.
- `command-notice:<sessionID>`: a short-lived (10-minute TTL) per-session
  confirmation record `{ id, summary, body, kind, at }` for the most recent
  `/ysk` command, used by the Desktop GUI and CLI/TUI to toast confirmations
  and show `/ysk` output in the status popover/panel while keeping `/ysk`
  output out of the session inbox and model context whenever Desktop/TUI
  presence is active (without presence, or if storing the notice fails, `/ysk`
  falls back to `ctx.session.synthetic` with a descriptive summary). It never
  stores project paths or secrets.
- AFK note ids: a bounded in-memory map (per session, at most 50 ids) from a
  short generation-tagged id (`n17-g1`) to `{ line, tag }`, assigned when a
  note is delivered in AFK mode (`createNoteIdRegistry` in `lib.js`), plus —
  since #127 — a bounded persisted map under `afk-note-ids` keeping the last
  200 issued ids across all sessions. Since #135 the persisted entries are
  `{ entries: [{ id, sessionID, key, tag, at }] }` where `key` is the
  SHA-256 hex of the normalized note line (computed server-side with
  `node:crypto`; `lib.js` and the `gui/` folder take no Node-only import): the
  id map stores a hash only and contains no note text. The issuing instance
  records the line in `seen` and persists global state, then writes its
  entry, both before the AFK prompt is sent — as a read-merge-write under
  the shared `afk-note-ids:write` lease, so concurrent instances do not drop
  each other's ids and the oldest entry prunes first — so another instance
  can resolve the id as soon as the agent can call the tools. If the prompt
  itself fails, the check falls through to the synthetic note with the line
  already in `seen` (the synthetic path re-adds it and the merge dedupes).
  The writes are best-effort: a lease, read or write failure is logged
  without a session id, note text or machine path and never breaks the
  prompt — the issuing instance still resolves the id from memory and the
  line fallback still works. Tool resolution checks the in-memory registry
  first, then this persisted map for the exact session and exact id, then
  (after `refreshGlobal`) the line in `seen` whose hash matches the entry's
  key, with the entry's stored tag. An unknown or pruned id, or an entry
  whose line is no longer in `seen`, records nothing and the agent falls
  back to the line (or a distinctive part of it); there is never a fallback
  to a different note.
  Legacy migration (#135): a 0.17.1 map whose entries still hold
  `{ id, sessionID, line, tag, at }` is sanitized on the first read or write
  after upgrade — at setup, on a persisted resolution, and on a merge write —
  under the same write lease: each legacy line is replaced by its hash
  `key` and dropped, a legacy entry with no usable line and no key is
  dropped, and a valid new-format entry is kept unchanged. The sanitized
  map is rewritten to storage and logs carry no session id or note text; if
  the rewrite fails, the in-memory sanitized snapshot still resolves and
  the prompt/line fallback are unaffected. Upgrade caveat: a still-running
  0.17.1 instance can write `{line}` entries back into the same shared
  `afk-note-ids` key after that migration, and 0.17.2 cannot prevent an old
  writer from doing so — mixed 0.17.1/0.17.2 instances do not guarantee
  legacy note text is gone; restart or upgrade every OpenCode
  service/plugin instance to 0.17.2 before relying on the migration.
  `seen`/`known`/feedback already
  persist bounded note lines for dedupe and learning, so the full line
  remains resolvable only through that existing bounded `seen` state;
  `projects`/`exclude` remain the boundary for which sessions are read.
  This is an additive storage key only: no storage schema version changes.
- `form:<formID>`: the stored mobile form used to reconcile replies and cancels.

There is no separate database. Removing the plugin entry stops new checks; the
stored state is only read when the plugin loads again.

## Scope

Scope is checked against the session's directory **before** the transcript is
read. A global install still receives idle events for every session, but an
out-of-scope session stops after the cheap session lookup. The
`you_should_know_check` tool returns the same message instead of running a
check.

## Desktop, CLI/TUI and mobile

- **Desktop:** the GUI renders the native pill and card. While the session is
  mounted it sends a presence heartbeat; a note produced then is stored as
  plugin-local state and stays pending until **Useful**, **Ask agent**,
  **Knew this**, **Known, good catch**, **Not useful** or **Dismiss**. A note
  queued before the GUI
  mounted is adopted into that state and removed from the inbox on the next
  heartbeat.
- **CLI/TUI:** the TUI part renders a status line and the `/ysk-panel` panel.
  While the session is open it sends the same presence heartbeat, so the note is
  stored in the shared pending state and a queued note is adopted. The panel
  actions call the same RPC; Useful and Ask send the note as a prompt because
  the terminal has no composer-attachment API.
- **Native mobile with a push device:** `mobile.js` discovers the local service
  from its registration file and creates a server form. The phone shows the
  field title (the note tag), the field description (the note line, plus the
  basis line when the note carries one) and the six choices, with a close
  button for neutral dismiss.
- **Native mobile without a push device:** no form is created; the host renders
  the synthetic message as a session update card. The plugin cannot restyle
  that view.
- **Other clients:** they do not load the GUI or TUI parts; the host renders the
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
  Feedback memory is in-context examples, not training, embeddings or a
  long-term model.
- It uses the session's current model unless `observerModel` selects a separate
  model for the side call.
- It checks at idle, so a long single-turn loop waits until the turn ends.
- There is no total check cap by default: `maxChecks: 0` is unlimited, so total
  spend grows with session length. A positive `maxChecks` is an optional hard
  stop. The per-check transcript cap and cadence remain the token controls.
- The note is capped by the parser, not by a separate severity model.
- The freshness re-check is a conservative deterministic heuristic, not a
  model call, and drops are visible in `/ysk memory` (count plus the last 10
  dropped notes). Only explicit status notes are ever dropped (not merged,
  never started, and similar, matched by a later block sharing the anchor);
  caveats and limitations are always delivered, even on an explicit fix
  signal, so the bounded dropped list only ever contains status notes.
  When in doubt it delivers the note.
