// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { ComposerPill, Plugin, Style, createKeyed, usePlugin } from "@opencode/plugin/gui"
import { Show, createSignal, onCleanup } from "solid-js"
import { formatNoteBasis, noteKey, pillFor } from "./lib.js"
import { YskRpc } from "./rpc.ts"

type YskNote = {
  tag: string
  line: string
  explanation?: string
  basedOnAt?: number
}

type YskOutcome = {
  lastSuccessAt?: number
  lastErrorAt?: number
  lastError?: string
  failures: number
  lastSkipAt?: number
  skipReason?: string
  skips: number
}

const NO_OUTCOME: YskOutcome = { failures: 0, skips: 0 }

function failedOutcome(outcome: YskOutcome | undefined): boolean {
  const current = outcome ?? NO_OUTCOME
  return current.failures > 0 || (current.lastErrorAt ?? 0) > (current.lastSuccessAt ?? 0)
}

function skipOutcome(outcome: YskOutcome | undefined): "" | "no-context" | "no-model" {
  const current = outcome ?? NO_OUTCOME
  if (failedOutcome(current) || current.skips <= 0) return ""
  return current.skipReason === "no-context" ? "no-context" : "no-model"
}

function statusNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function formatTime(value: number | undefined): string {
  if (!value) return "never"
  try {
    return new Date(value).toLocaleString()
  } catch {
    return "unknown"
  }
}

// The host renders plugin pill labels as text, so the heartbeat dot is a
// ::before on the button. The accessible name is stable per state, which keeps
// the selector scoped to this pill without styling another plugin's pill.
const HEARTBEAT_CSS = `
@keyframes ysk-heartbeat {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.7); }
}
[data-slot="session-plugin-pill"][aria-label="You should know is watching this session"]::before,
[data-slot="session-plugin-pill"][aria-label="You should know is paused"]::before,
[data-slot="session-plugin-pill"][aria-label="You should know is connecting to the server"]::before,
[data-slot="session-plugin-pill"][aria-label="You should know is not watching this project"]::before,
[data-slot="session-plugin-pill"][aria-label="The last observer check failed"]::before,
[data-slot="session-plugin-pill"][aria-label="You should know is waiting for context"]::before,
[data-slot="session-plugin-pill"][aria-label="The observer has no model available"]::before {
  content: "";
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--v2-text-text-faint, #9ca3af);
}
[data-slot="session-plugin-pill"][aria-label="You should know is watching this session"]::before {
  background: var(--v2-state-fg-success, #22c55e);
  animation: ysk-heartbeat 1.8s ease-in-out infinite;
}
[data-slot="session-plugin-pill"][aria-label="The last observer check failed"]::before,
[data-slot="session-plugin-pill"][aria-label="The observer has no model available"]::before {
  background: var(--v2-state-fg-warning, #f59e0b);
}
.ysk-status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--v2-state-fg-success, #22c55e);
  animation: ysk-heartbeat 1.8s ease-in-out infinite;
}
.ysk-status-dot[data-state="paused"],
.ysk-status-dot[data-state="connecting"],
.ysk-status-dot[data-state="scope"],
.ysk-status-dot[data-state="skipped-context"] {
  background: var(--v2-text-text-faint, #9ca3af);
  animation: none;
}
.ysk-status-dot[data-state="failed"],
.ysk-status-dot[data-state="skipped-model"] {
  background: var(--v2-state-fg-warning, #f59e0b);
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  [data-slot="session-plugin-pill"][aria-label="You should know is watching this session"]::before,
  .ysk-status-dot {
    animation: none;
  }
}
`

function StatusPill(props: {
  enabled: boolean
  checking: boolean
  reachable: boolean
  eligible: boolean
  outcome: YskOutcome
}) {
  const paused = () => props.reachable && props.enabled === false
  const outOfScope = () => props.reachable && !paused() && !props.eligible
  const failed = () =>
    props.reachable &&
    !paused() &&
    !outOfScope() &&
    !props.checking &&
    failedOutcome(props.outcome)
  const skip = () =>
    props.reachable && !paused() && !outOfScope() && !props.checking && !failed()
      ? skipOutcome(props.outcome)
      : ""
  const state = () =>
    props.checking
      ? "checking"
      : !props.reachable
        ? "connecting"
        : paused()
          ? "paused"
          : outOfScope()
            ? "scope"
            : failed()
              ? "failed"
              : skip() === "no-context"
                ? "skipped-context"
                : skip()
                  ? "skipped-model"
                  : "watching"
  const label = () =>
    props.checking
      ? "You should know \u00b7 checking\u2026"
      : !props.reachable
        ? "You should know \u00b7 connecting\u2026"
        : paused()
          ? "You should know \u00b7 paused"
          : outOfScope()
            ? "You should know \u00b7 out of scope"
            : failed()
              ? "You should know \u00b7 check failed"
              : skip() === "no-context"
                ? "You should know \u00b7 waiting for context"
                : skip()
                  ? "You should know \u00b7 observer unavailable"
                  : "You should know \u00b7 watching"
  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "8px", padding: "2px 0" }}>
      <div
        style={{
          display: "inline-flex",
          "align-items": "center",
          gap: "8px",
          "align-self": "flex-start",
          "max-width": "100%",
          padding: "5px 10px",
          "border-radius": "999px",
          border: "0.5px solid var(--v2-border-border-base, rgba(127,127,127,0.25))",
          background: "var(--v2-background-bg-layer-01, rgba(127,127,127,0.08))",
          "font-size": "13px",
          "line-height": "1.4",
          color: "var(--v2-text-text-muted, inherit)",
        }}
      >
        <span class="ysk-status-dot" data-state={state()} />
        <span
          style={{
            "min-width": 0,
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
          }}
        >
          {label()}
        </span>
      </div>
      <div style={{ "font-size": "12px", opacity: 0.65, "padding-left": "2px" }}>
        {props.checking
          ? "The side observer is checking this session now."
          : !props.reachable
            ? "The observer server is not reachable. This pill updates when a status response arrives."
            : paused()
              ? "Automatic checks are off. Run /ysk enabled on to resume."
              : outOfScope()
                ? "This project is outside the observer's scope. Add it to projects or remove it from exclude to enable watching."
                : failed()
                  ? "The last observer check failed. Watching means the server is connected and this session is eligible, not that checks succeed."
                  : skip() === "no-context"
                    ? "The session does not have enough transcript for a check yet. The observer is waiting for context."
                    : skip()
                      ? "The observer could not find a usable model for the side call, so no note can be produced."
                      : "The side observer is watching this session. Notes appear here when something matters."}
      </div>
      <div style={{ "font-size": "12px", opacity: 0.65, "padding-left": "2px" }}>
        Last successful check: {formatTime(props.outcome.lastSuccessAt)}
      </div>
      <Show when={skip()}>
        <div style={{ "font-size": "12px", opacity: 0.65, "padding-left": "2px" }}>
          Last skipped check: {formatTime(props.outcome.lastSkipAt)}
        </div>
      </Show>
      <Show when={failed()}>
        <div
          style={{
            "font-size": "12px",
            "padding-left": "2px",
            color: "var(--v2-state-fg-warning, #f59e0b)",
          }}
        >
          Last error: {props.outcome.lastError ?? "unknown error"}
        </div>
      </Show>
    </div>
  )
}

function newID(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `ysk-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}

function NoteCard(props: {
  session: any
  note: YskNote | undefined
  enabled: boolean
  checking: boolean
  reachable: boolean
  eligible: boolean
  outcome: YskOutcome
  close: () => void
  cleared: (line: string) => void
}) {
  const ctx = usePlugin()
  const note = () => props.note
  const [busy, setBusy] = createSignal(false)

  const dismiss = async () => {
    const current = note()
    if (!current?.line) {
      props.close()
      return
    }
    setBusy(true)
    try {
      await (props.session.server.client as any).rpc(YskRpc).dismiss({
        sessionID: props.session.id,
        line: current.line,
      })
      props.cleared(current.line)
    } catch (error) {
      ctx.toast.show({ title: "You should know", message: String(error), variant: "error" })
    } finally {
      setBusy(false)
      props.close()
    }
  }

  const known = async () => {
    const current = note()
    if (!current?.line) return
    setBusy(true)
    try {
      const client = (props.session.server.client as any).rpc(YskRpc)
      await client.markKnown({
        sessionID: props.session.id,
        line: current.line,
      })
      // No verdict: known already removed the line from useful/dismissed.
      await client.dismiss({ sessionID: props.session.id, line: current.line })
      props.cleared(current.line)
    } catch (error) {
      ctx.toast.show({ title: "You should know", message: String(error), variant: "error" })
    } finally {
      setBusy(false)
      props.close()
    }
  }

  // Useful and Ask deliver the same note into the composer; only the verdict
  // differs. The card is cleared after the server settles the note (or, for
  // Ask, when the composer copy is made).
  const attachNote = (current: YskNote): boolean => {
    const screen = ctx.screen.current()
    if (!screen) return false
    const tag = current.tag ?? "You should know"
    const basis = formatNoteBasis(current)
    screen.composer.attach({
      type: "note",
      origin: ctx.id,
      commentID: newID(),
      label: tag,
      title: current.line,
      subtitle: "Side observer",
      icon: "info",
      subject: [`${tag}: ${current.line}`, current.explanation ?? "", basis]
        .filter(Boolean)
        .join("\n\n"),
      comment: "",
    })
    screen.composer.focus()
    return true
  }

  const recordVerdict = async (
    verdict: "useful" | "not_useful" | "known_useful",
    deliver = false,
  ) => {
    const current = note()
    if (!current?.line) {
      props.close()
      return
    }
    if (deliver) attachNote(current)
    setBusy(true)
    try {
      await (props.session.server.client as any).rpc(YskRpc).dismiss({
        sessionID: props.session.id,
        line: current.line,
        verdict,
      })
      props.cleared(current.line)
    } catch (error) {
      // A failed verdict write leaves the note pending. For Useful the
      // composer still has the copy; keep the card so it can be retried.
      ctx.toast.show({ title: "You should know", message: String(error), variant: "error" })
    } finally {
      setBusy(false)
      props.close()
    }
  }

  const useful = () => recordVerdict("useful", true)
  // Known, good catch: one server composite (record useful, then mark known preserving it).
  // It does not attach the note like Useful does.
  const knownUseful = () => recordVerdict("known_useful")
  const notUseful = () => recordVerdict("not_useful")

  const ask = () => {
    const current = note()
    if (!current?.line || !attachNote(current)) return
    // Asking is neutral: attach the note for explanation or verification
    // without recording a useful verdict.
    void (props.session.server.client as any)
      .rpc(YskRpc)
      .dismiss({ sessionID: props.session.id, line: current.line })
      .then(() => props.cleared(current.line))
      .catch(() => {})
    props.close()
  }

  return (
    <Show
      when={note()}
      fallback={
        <StatusPill
          enabled={props.enabled}
          checking={props.checking}
          reachable={props.reachable}
          eligible={props.eligible}
          outcome={props.outcome}
        />
      }
    >
      {(current) => (
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "10px",
            padding: "2px 0",
          }}
        >
          <div style={{ display: "flex", "align-items": "flex-start", gap: "9px" }}>
            <ctx.ui.Icon name={current().tag === "Heads up" ? "warning" : "info"} size="normal" />
            <div style={{ flex: 1, "min-width": 0 }}>
              <div
                style={{
                  "font-size": "11px",
                  "font-weight": 650,
                  "letter-spacing": "0.045em",
                  "text-transform": "uppercase",
                  opacity: 0.6,
                }}
              >
                {current().tag ?? "You should know"}
              </div>
              <div
                style={{
                  "font-size": "14px",
                  "font-weight": 600,
                  "line-height": 1.35,
                  "margin-top": "3px",
                }}
              >
                {current().line}
              </div>
            </div>
            <ctx.ui.IconButton icon="close" label="Close" size="small" onClick={props.close} />
          </div>

          <Show when={current().explanation}>
            <ctx.ui.Markdown text={current().explanation!} />
          </Show>

          <Show when={formatNoteBasis(current())}>
            {(basis) => (
              <div style={{ "font-size": "12px", opacity: 0.65 }}>{basis}</div>
            )}
          </Show>

          <div
            style={{
              display: "flex",
              gap: "8px",
              "justify-content": "flex-end",
              "flex-wrap": "wrap",
            }}
          >
            <ctx.ui.Button size="small" variant="contrast" disabled={busy()} onClick={useful}>
              Useful
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={ask}>
              Ask agent
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={known}>
              Knew this
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={knownUseful}>
              Known, good catch
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost" disabled={busy()} onClick={notUseful}>
              Not useful
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost" disabled={busy()} onClick={dismiss}>
              Dismiss
            </ctx.ui.Button>
          </div>
        </div>
      )}
    </Show>
  )
}

export default Plugin.define({
  setup(ctx) {
    const [checking, setChecking] = createSignal<Record<string, boolean>>({})
    const [enabled, setEnabled] = createSignal<Record<string, boolean>>({})
    const [eligible, setEligible] = createSignal<Record<string, boolean>>({})
    const [reachable, setReachable] = createSignal<Record<string, boolean>>({})
    const [outcome, setOutcome] = createSignal<Record<string, YskOutcome>>({})
    const [notes, setNotes] = createSignal<Record<string, YskNote>>({})
    const generations = new Map<string, number>()

    ctx.add(Style, HEARTBEAT_CSS)

    const clearKey = (key: string, line?: string) => {
      generations.set(key, (generations.get(key) ?? 0) + 1)
      const current = notes()[key]
      // A newer note may have arrived while the card showed an older one. Only
      // remove the cached note the person actually acted on.
      if (line && current && noteKey(current.line) !== noteKey(line)) return
      setNotes((previous) => {
        if (!(key in previous)) return previous
        const next = { ...previous }
        delete next[key]
        return next
      })
    }

    createKeyed(
      () => ctx.sessions.current(),
      (session) => {
        let alive = true
        let inFlight = false
        const key = session.key

        const tick = async () => {
          if (!alive || inFlight) return
          inFlight = true
          const generation = generations.get(key) ?? 0
          try {
            // Ask the session's own server; a mounted session can live on a
            // different server than the desktop app's built-in one.
            const result = await session.server.client.rpc(YskRpc).status({ sessionID: session.id })
            if (!alive) return
            setReachable((previous) => ({ ...previous, [key]: true }))
            setChecking((previous) => ({ ...previous, [key]: Boolean(result?.checking) }))
            // An older server has no `enabled`; treat that as enabled rather
            // than showing a paused pill it cannot mean.
            setEnabled((previous) => ({ ...previous, [key]: result?.enabled !== false }))
            // Eligibility is explicit: a server that does not report it must
            // not be presented as watching this project.
            setEligible((previous) => ({ ...previous, [key]: result?.eligible === true }))
            const lastSuccessAt = statusNumber(result?.lastSuccessAt)
            const lastErrorAt = statusNumber(result?.lastErrorAt)
            const lastSkipAt = statusNumber(result?.lastSkipAt)
            const failures =
              typeof result?.failures === "number" && Number.isFinite(result.failures)
                ? Math.max(0, Math.round(result.failures))
                : 0
            const skips =
              typeof result?.skips === "number" && Number.isFinite(result.skips)
                ? Math.max(0, Math.round(result.skips))
                : 0
            const skipReason =
              result?.skipReason === "no-context" || result?.skipReason === "no-model"
                ? result.skipReason
                : undefined
            setOutcome((previous) => ({
              ...previous,
              [key]: {
                ...(lastSuccessAt !== undefined ? { lastSuccessAt } : {}),
                ...(lastErrorAt !== undefined ? { lastErrorAt } : {}),
                ...(typeof result?.lastError === "string" && result.lastError
                  ? { lastError: result.lastError }
                  : {}),
                ...(lastSkipAt !== undefined ? { lastSkipAt } : {}),
                ...(skipReason ? { skipReason } : {}),
                failures,
                skips,
              },
            }))
            // A status response that started before Useful/Ask/Knew/Not useful/
            // Dismiss must not put the cleared note back. The next tick reads
            // the new state.
            if ((generations.get(key) ?? 0) !== generation) return
            setNotes((previous) => {
              const next = { ...previous }
              const note = result?.note
              if (note && typeof note.line === "string" && note.line) {
                next[key] = note
              } else {
                delete next[key]
              }
              return next
            })
          } catch {
            // The server may be restarting. Stop claiming a heartbeat until a
            // successful status response proves the observer is reachable.
            if (alive) setReachable((previous) => ({ ...previous, [key]: false }))
          } finally {
            inFlight = false
          }
        }

        void tick()
        const timer = setInterval(tick, 1500)

        // Tell the server this session is mounted on the desktop. It suppresses
        // a new mobile form and makes the observer store the note here instead
        // of in the session inbox.
        const presence = async () => {
          if (!alive) return
          try {
            await session.server.client.rpc(YskRpc).presence({ sessionID: session.id })
          } catch {
            // The server may be restarting; the next heartbeat retries.
          }
        }
        void presence()
        const presenceTimer = setInterval(presence, 30_000)

        onCleanup(() => {
          alive = false
          clearInterval(timer)
          clearInterval(presenceTimer)
          clearKey(key)
          // A remounted session must prove reachability again before it can
          // show a heartbeat.
          for (const signal of [setReachable, setEligible, setOutcome]) {
            signal((previous) => {
              if (!(key in previous)) return previous
              const next = { ...previous }
              delete next[key]
              return next
            })
          }
        })
      },
      { equals: (previous, next) => previous.key === next.key },
    )

    ctx.add(ComposerPill, {
      id: "note",
      order: -10,
      show: (input) =>
        pillFor(
          notes()[input.session.key],
          checking()[input.session.key],
          enabled()[input.session.key] ?? true,
          reachable()[input.session.key] ?? false,
          eligible()[input.session.key] === true,
          failedOutcome(outcome()[input.session.key]),
          skipOutcome(outcome()[input.session.key]),
        ),
      menu: (input) => (
        <NoteCard
          session={input.session}
          note={notes()[input.session.key]}
          enabled={enabled()[input.session.key] ?? true}
          checking={Boolean(checking()[input.session.key])}
          reachable={reachable()[input.session.key] ?? false}
          eligible={eligible()[input.session.key] === true}
          outcome={outcome()[input.session.key] ?? NO_OUTCOME}
          close={input.close}
          cleared={(line) => clearKey(input.session.key, line)}
        />
      ),
    })
  },
})
