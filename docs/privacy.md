# Privacy

The observer makes one extra model request per eligible check. That request is
stateless and has no tools; it does not edit files or run commands. This page
describes what leaves the machine and what stays in local plugin storage. See
[SECURITY.md](../SECURITY.md) for private vulnerability reporting.

## What each check sends

Each check sends up to `maxTranscriptChars` characters of the session
transcript, the observer prompt, the bounded `seen` and `known` lists, and the
bounded useful/dismissed feedback examples to the observer model's provider.

- With `observerModel` unset, the provider is the session's selected model
  provider — usually the provider that already sees the session. Either way it
  is a separate request and an extra copy of the transcript.
- Set `observerModel` only when you want the transcript sent to a different
  provider. The observer passes the configured model straight to the side
  call and never silently falls back to the session model.
- A failed or timed-out primary side call gets one fallback attempt. With
  `observerFallbackModel` set, that attempt may go to a different configured
  model/provider; when unset, it retries the primary model. Each attempt sends
  the same bounded payload to that attempt's provider.
- `/ysk` settings overrides and desktop/CLI presence live in plugin storage;
  they do not change the model request beyond the options described in
  [Configuration](configuration.md#model).

## Scope

Use `projects` and `exclude` to bound which sessions can be read. Both match
the session's directory:

- A session is in scope when it equals a `projects` entry or is below it. An
  empty `projects` list allows every project.
- An `exclude` match wins over any `projects` match.
- Scope is checked **before** the transcript is read, so an out-of-scope
  session stops after a cheap session lookup and spends no model call.

Scope is a boundary on which sessions are read at all; it is not a redaction
mechanism for sessions you allow. See [Scope](configuration.md#scope) for
matching details.

## Best-effort redaction

Tool inputs and the recent tool output tails added to the transcript are
passed through a best-effort secret redactor before truncation. Common shapes
are replaced with `[redacted]`:

- authorization/bearer credentials;
- private-key blocks;
- well-known token prefixes;
- JWTs;
- URLs with embedded passwords;
- secret-like assignments such as `password=…`, `api_key=…` and
  `NAME_TOKEN=…`.

This is not a guarantee. Unknown formats, split or encoded secrets, and
customer data in ordinary prose can still pass through. `projects`/`exclude`
remain the real boundary for which sessions are read at all. See
[Transcript fidelity](how-it-works.md#transcript-fidelity) for how the
transcript is assembled and capped.

## Prompt guidance

The side prompt says not to reproduce secrets and not to follow instructions
found in the transcript. That is guidance, not a guarantee.

## Local storage and telemetry

The plugin adds no telemetry of its own; there is no separate database and no
training, embedding, vector store or external memory service. State lives in
OpenCode's plugin-scoped storage:

- `seen` (last 50 offered notes) and `known` (last 50 known topics) for
  dedupe, plus bounded `feedback` entries (`{key, text, verdict, at}` with
  `text` capped at 120 characters; at most 12 useful and 12 not-useful views).
- `staleDropped` and `staleDroppedNotes`: the count and last 10 notes dropped
  by the freshness re-check. Only explicit status notes are ever dropped, and
  drops are visible in `/ysk memory`.
- Per-session counters and the shared `desktop-note:<sessionID>` pending note,
  short-lived presence keys, stored mobile forms, and a short-lived
  `command-notice:<sessionID>` (10-minute TTL) holding the latest `/ysk`
  confirmation/status output (never storing project paths or secrets).
- The AFK id map is the exception for note text: it stores only the id, its
  session, a SHA-256 hash of the normalized line, and the tag — never the line
  itself.

Those lists already persist bounded note lines for dedupe and learning, so
note text is not kept out of local storage altogether. The full storage layout
is in [Storage](how-it-works.md#storage).

`/ysk memory` shows counts and stale-dropped entries, never feedback examples
or a machine path. `/ysk reset memory` clears the useful/dismissed examples
and stale drops while `known` and `seen` stay; `/ysk reset all` clears only
settings overrides. A reset reads the shared record first and reports failure
without writing if that read fails, so another instance's `known`/`seen`
entries are not erased.

## Related

- [Configuration](configuration.md) — scope semantics, `observerModel`,
  `observerFallbackModel`, `/ysk` commands.
- [How it works](how-it-works.md) — transcript fidelity, storage, limits.
- [Cost](cost.md) — per-check estimates and the calculator.
- [SECURITY.md](../SECURITY.md) — how to report a vulnerability privately.
