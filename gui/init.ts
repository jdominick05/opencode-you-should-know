// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Desktop GUI window half (Psychoscript, contract 1.22). The server owns the
// observer, checks and storage; this half only polls YskRpc status, sends
// presence and calls the existing RPC actions.

import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  GUI_ACTIONS,
  NO_OUTCOME,
  POLL_SECONDS,
  PRESENCE_SECONDS,
  RPC_ID,
  TAG_HEADS_UP,
  TAG_YOU_SHOULD_KNOW,
  applyStatusFailure,
  applyStatusSuccess,
  clearNoteOnSuccess,
  decodeActionResponse,
  decodeStatusResponse,
  formatNoteBasis,
  formatTime,
  guiPillInfo,
  guiPillView,
  noteAttachment,
  runGuiAction,
  sessionSignature,
} from "./model.ts"

function errorText(error) {
  if (typeof error === "string" && error) return error
  if (error && typeof error.message === "string" && error.message) return error.message
  try {
    return String(error)
  } catch {
    return "Unknown error"
  }
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Composer = ctx.GetService("Composer")
  const Toast = ctx.GetService("Toast")
  const Popover = ctx.GetService("Popover")
  const Sessions = ctx.GetService("Sessions")
  const changed = ctx.CreateSignal()
  const monitors = new Map()
  let routedId = ""
  let disposed = false

  function rpcOptions(state) {
    const options = {}
    if (state?.server) options.server = state.server
    if (state?.directory) options.directory = state.directory
    return Object.keys(options).length > 0 ? options : undefined
  }

  async function callRpc(method, input, state) {
    let response
    try {
      response = await Server.RpcAsync(RPC_ID, method, input, rpcOptions(state))
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
    return method === "status"
      ? decodeStatusResponse(response)
      : decodeActionResponse(response)
  }

  function applyFields(state, next) {
    const before = sessionSignature(state)
    Object.assign(state, next)
    if (sessionSignature(state) !== before) changed.Fire()
  }

  async function refresh(state) {
    if (!state.alive || disposed || state.inFlight) return
    state.inFlight = true
    const generation = state.generation
    try {
      const result = await callRpc(
        "status",
        { sessionID: state.sessionId },
        state,
      )
      if (!state.alive || disposed) return
      if (result.ok) {
        applyFields(state, applyStatusSuccess(state, result.status, generation))
      } else {
        applyFields(state, applyStatusFailure())
      }
    } finally {
      state.inFlight = false
    }
  }

  async function beat(state) {
    if (!state.alive || disposed) return
    // Presence failures are retried on the next heartbeat, as in the old GUI.
    await callRpc("presence", { sessionID: state.sessionId }, state)
  }

  function startPolling(state) {
    state.handles.push(
      task.spawn(async () => {
        await refresh(state)
        while (state.alive && !disposed) {
          await task.wait(POLL_SECONDS)
          if (!state.alive || disposed) return
          await refresh(state)
        }
      }),
    )
  }

  function startPresence(state) {
    state.handles.push(
      task.spawn(async () => {
        await beat(state)
        while (state.alive && !disposed) {
          await task.wait(PRESENCE_SECONDS)
          if (!state.alive || disposed) return
          await beat(state)
        }
      }),
    )
  }

  function startMonitor(info) {
    const state = {
      sessionId: info.id,
      directory: info.directory ?? "",
      server: info.server ?? "",
      reachable: false,
      checking: false,
      enabled: true,
      eligible: false,
      outcome: NO_OUTCOME,
      note: undefined,
      generation: 0,
      busy: false,
      alive: true,
      inFlight: false,
      handles: [],
    }
    monitors.set(state.sessionId, state)
    startPolling(state)
    startPresence(state)
    return state
  }

  function ensureMonitor(sessionId, directory, server) {
    if (typeof sessionId !== "string" || !sessionId) return null
    let state = monitors.get(sessionId)
    if (!state) return startMonitor({ id: sessionId, directory, server })
    if (typeof directory === "string" && directory) state.directory = directory
    if (typeof server === "string" && server) state.server = server
    return state
  }

  function stopMonitor(sessionId) {
    const state = monitors.get(sessionId)
    if (!state) return
    state.alive = false
    monitors.delete(sessionId)
    for (const handle of state.handles) {
      try {
        task.cancel(handle)
      } catch {
        // The host may already have cancelled a finished task.
      }
    }
  }

  function sessionInfo(session) {
    if (!session || typeof session.id !== "string" || !session.id) return null
    return {
      id: session.id,
      directory: typeof session.directory === "string" ? session.directory : "",
      server: typeof session.serverId === "string" ? session.serverId : "",
    }
  }

  // Mirror the old mounted-session ownership: one routed session is watched
  // at a time, keyed by its session id, and cleaned up when the route changes.
  function switchRouted(session) {
    const next = sessionInfo(session)
    const nextId = next ? next.id : ""
    if (nextId === routedId) {
      if (next) ensureMonitor(next.id, next.directory, next.server)
      return
    }
    for (const sessionId of [...monitors.keys()]) {
      if (sessionId !== nextId) stopMonitor(sessionId)
    }
    routedId = nextId
    if (next) ensureMonitor(next.id, next.directory, next.server)
    changed.Fire()
  }

  Sessions.RoutedChanged.Connect((session) => switchRouted(session))
  switchRouted(Sessions.Routed())

  ctx.Disposing.Connect(() => {
    disposed = true
    for (const sessionId of [...monitors.keys()]) stopMonitor(sessionId)
  })

  function stateForShow(props) {
    const sessionId = typeof props?.sessionId === "string" ? props.sessionId : ""
    if (!sessionId) return null
    const existing = monitors.get(sessionId)
    if (existing) return existing
    return ensureMonitor(
      sessionId,
      typeof props?.directory === "string" ? props.directory : "",
      "",
    )
  }

  async function act(sessionId, actionId) {
    const state = monitors.get(sessionId)
    const note = state?.note
    Popover.Close()
    if (!state || !note) return
    if (state.busy) return
    applyFields(state, { busy: true })
    let settled = false
    try {
      await runGuiAction(actionId, note, {
        attach: (current) => {
          const id = Composer.AttachNote(noteAttachment(current, ctx.id))
          if (!id) return false
          Composer.Focus()
          return true
        },
        markKnown: async (current) => {
          const result = await callRpc(
            "markKnown",
            { sessionID: sessionId, line: current.line },
            state,
          )
          if (!result.ok) throw new Error(result.error)
        },
        dismiss: async (current, verdict) => {
          const input = {
            sessionID: sessionId,
            line: current.line,
            ...(verdict ? { verdict } : {}),
          }
          const result = await callRpc("dismiss", input, state)
          if (!result.ok) throw new Error(result.error)
        },
      })
      const cleared = clearNoteOnSuccess(state, note.line)
      applyFields(state, {
        generation: cleared.generation,
        note: cleared.note,
        busy: false,
      })
      settled = true
    } catch (error) {
      Toast.Error("You should know", errorText(error))
    } finally {
      if (!settled) applyFields(state, { busy: false })
    }
  }

  function renderNoteMenu(view, state, info) {
    const note = state.note
    const tag =
      typeof note?.tag === "string" && note.tag ? note.tag : TAG_YOU_SHOULD_KNOW
    const headsUp = tag === TAG_HEADS_UP
    const explanation =
      typeof note?.explanation === "string" ? note.explanation : ""
    const basis = formatNoteBasis(note)
    const busy = state.busy === true
    const children = [
      ui.row({ key: "ysk-note-head", w: "full", gap: 8, align: "start" }, [
        ui.icon(headsUp ? "warning" : "info", {
          key: "ysk-note-icon",
          size: 16,
          ...(headsUp ? { tone: "warning" } : { color: "icon-base" }),
        }),
        ui.col({ key: "ysk-note-heading", grow: 1, minW: 0, gap: 2 }, [
          ui.text(tag.toUpperCase(), {
            key: "ysk-note-tag",
            size: 11,
            weight: "semibold",
            tracking: 0.5,
            color: "text-weak",
          }),
          ui.text(note.line, {
            key: "ysk-note-line",
            size: 14,
            weight: "semibold",
            color: "text-strong",
            wrap: true,
          }),
        ]),
        ui.iconButton({
          key: "ysk-note-close",
          icon: "close",
          label: "Close",
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => Popover.Close()),
        }),
      ]),
    ]
    if (explanation) {
      children.push(
        ui.markdown({ key: "ysk-note-explanation", source: explanation }),
      )
    }
    if (basis) {
      children.push(
        ui.text(basis, {
          key: "ysk-note-basis",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      )
    }
    children.push(ui.divider({ key: "ysk-note-divider" }))
    children.push(
      ui.row(
        { key: "ysk-note-actions", w: "full", gap: 6, wrap: true, justify: "end" },
        GUI_ACTIONS.map((action) =>
          ui.button({
            key: `ysk-action-${action.id}`,
            text: action.label,
            variant: action.variant,
            size: "small",
            disabled: busy,
            onPress: view.Handler(() => {
              void act(state.sessionId, action.id)
            }),
          }),
        ),
      ),
    )
    return ui.col({ key: "ysk-note", w: "full", gap: 10, py: 2 }, children)
  }

  function renderStatusMenu(view, state, info) {
    const outcome = state.outcome ?? NO_OUTCOME
    const children = [
      ui.row({ key: "ysk-status-head", w: "full", gap: 8, align: "center" }, [
        ui.icon(info.icon || "info", {
          key: "ysk-status-icon",
          size: 16,
          ...(info.tone ? { tone: info.tone } : { color: "icon-base" }),
        }),
        ui.text(info.label, {
          key: "ysk-status-label",
          size: 13,
          weight: "semibold",
          color: "text-strong",
          grow: 1,
          wrap: true,
        }),
      ]),
      ui.text(info.description, {
        key: "ysk-status-description",
        size: 12,
        color: "text-weak",
        wrap: true,
      }),
      ui.text(`Last successful check: ${formatTime(outcome.lastSuccessAt)}`, {
        key: "ysk-status-success",
        size: 12,
        color: "text-weak",
        wrap: true,
      }),
    ]
    if (info.skip) {
      children.push(
        ui.text(`Last skipped check: ${formatTime(outcome.lastSkipAt)}`, {
          key: "ysk-status-skip",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      )
    }
    if (info.failed) {
      children.push(
        ui.text(`Last error: ${outcome.lastError ?? "unknown error"}`, {
          key: "ysk-status-error",
          size: 12,
          color: "status-warning",
          wrap: true,
        }),
      )
    }
    return ui.col({ key: "ysk-status", w: "full", gap: 8, py: 2 }, children)
  }

  function renderMenu(view, state) {
    const info = guiPillInfo(state)
    if (info.kind === "note") return renderNoteMenu(view, state, info)
    return renderStatusMenu(view, state, info)
  }

  ctx.AddComposerPill({
    id: "note",
    order: -10,
    show: (props) => {
      const state = stateForShow(props)
      if (!state) return null
      return guiPillView(state)
    },
    renderMenu: (view, props) => {
      const sessionId = typeof props?.sessionId === "string" ? props.sessionId : ""
      const state = monitors.get(sessionId)
      if (!state) return null
      return view.Memo("ysk-menu", `${sessionId}:${changed.Version()}`, () =>
        renderMenu(view, state),
      )
    },
  })
})
