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
  shouldToastCommand,
  statusBadgeFor,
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
        const next = applyStatusSuccess(state, result.status, generation)
        if (next.lastCommand) {
          if (shouldToastCommand(next.lastCommand, state.seenCommandId, state.mountedAt)) {
            state.seenCommandId = next.lastCommand.id
            if (next.lastCommand.kind === "error") {
              Toast.Error(TAG_YOU_SHOULD_KNOW, next.lastCommand.summary)
            } else if (next.lastCommand.kind === "ok") {
              Toast.Success(TAG_YOU_SHOULD_KNOW, next.lastCommand.summary)
            } else {
              Toast.Info(TAG_YOU_SHOULD_KNOW, next.lastCommand.summary)
            }
          } else if (!state.seenCommandId) {
            state.seenCommandId = next.lastCommand.id
          }
        }
        applyFields(state, next)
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
      afk: false,
      outcome: NO_OUTCOME,
      lastCommand: undefined,
      note: undefined,
      mountedAt: Date.now(),
      seenCommandId: "",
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

  function renderCommandNoticeFrame(cmd, keyPrefix) {
    const cmdVariant =
      cmd.kind === "error" ? "warning" : cmd.kind === "ok" ? "success" : "subtle"
    const cmdLabel =
      cmd.kind === "error" ? "Error" : cmd.kind === "ok" ? "Updated" : "Info"
    return ui.frame(
      {
        key: `${keyPrefix}-command`,
        direction: "col",
        w: "full",
        px: 10,
        py: 8,
        gap: 4,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 8,
      },
      [
        ui.row({ key: `${keyPrefix}-command-head`, w: "full", gap: 8, align: "center" }, [
          ui.text("Last /ysk command", {
            key: `${keyPrefix}-command-title`,
            size: 11,
            weight: "semibold",
            color: "text-weak",
          }),
          ui.spacer({ key: `${keyPrefix}-command-spacer` }),
          ui.badge({
            key: `${keyPrefix}-command-badge`,
            text: cmdLabel,
            variant: cmdVariant,
          }),
        ]),
        ui.text(cmd.body, {
          key: `${keyPrefix}-command-body`,
          size: 12,
          color: cmd.kind === "error" ? "status-warning" : "text-base",
          wrap: true,
          selectable: true,
        }),
      ],
    )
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
    const actionButton = (action) =>
      ui.button({
        key: `ysk-action-${action.id}`,
        text: action.label,
        variant: action.variant,
        size: "small",
        disabled: busy,
        onPress: view.Handler(() => {
          void act(state.sessionId, action.id)
        }),
      })

    const headChildren = [
      ui.badge({
        key: "ysk-note-badge",
        text: tag,
        variant: headsUp ? "warning" : "accent",
        icon: headsUp ? "warning" : "info",
      }),
    ]
    if (state.afk) {
      headChildren.push(
        ui.badge({
          key: "ysk-note-afk-badge",
          text: "AFK",
          variant: "warning",
        }),
      )
    }
    headChildren.push(
      ui.spacer({ key: "ysk-note-head-spacer" }),
      ui.iconButton({
        key: "ysk-note-close",
        icon: "close",
        label: "Close",
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => Popover.Close()),
      }),
    )

    const children = [
      ui.row({ key: "ysk-note-head", w: "full", gap: 6, align: "center" }, headChildren),
      ui.text(note.line, {
        key: "ysk-note-line",
        size: 14,
        weight: "semibold",
        color: "text-strong",
        wrap: true,
      }),
    ]
    if (explanation) {
      children.push(
        ui.frame(
          {
            key: "ysk-note-body",
            direction: "col",
            w: "full",
            px: 10,
            py: 8,
            gap: 6,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
            radius: 8,
          },
          [ui.markdown({ key: "ysk-note-explanation", source: explanation })],
        ),
      )
    }
    if (basis) {
      children.push(
        ui.text(basis, {
          key: "ysk-note-basis",
          size: 11,
          color: "text-weak",
          wrap: true,
        }),
      )
    }
    children.push(ui.divider({ key: "ysk-note-divider" }))
    children.push(
      ui.col({ key: "ysk-note-actions", w: "full", gap: 6 }, [
        ui.row(
          { key: "ysk-note-actions-primary", w: "full", gap: 6, wrap: true, justify: "start" },
          GUI_ACTIONS.slice(0, 3).map(actionButton),
        ),
        ui.row(
          { key: "ysk-note-actions-secondary", w: "full", gap: 6, wrap: true, justify: "start" },
          GUI_ACTIONS.slice(3).map(actionButton),
        ),
      ]),
    )
    if (state.lastCommand) {
      children.push(renderCommandNoticeFrame(state.lastCommand, "ysk-note"))
    }
    return ui.col({ key: "ysk-note", w: "full", gap: 10, py: 2 }, children)
  }

  function renderStatusMenu(view, state, info) {
    const outcome = state.outcome ?? NO_OUTCOME
    const badge = statusBadgeFor(info)
    const detailRows = [
      ui.row({ key: "ysk-status-afk-row", w: "full", gap: 8, align: "center" }, [
        ui.text("AFK mode", {
          key: "ysk-status-afk-label",
          size: 12,
          color: "text-weak",
        }),
        ui.spacer({ key: "ysk-status-afk-spacer" }),
        ui.badge({
          key: "ysk-status-afk-badge",
          text: state.afk ? "On \u00b7 main agent" : "Off",
          variant: state.afk ? "warning" : "subtle",
        }),
      ]),
      ui.row({ key: "ysk-status-success-row", w: "full", gap: 8, align: "center" }, [
        ui.text("Last check", {
          key: "ysk-status-success-label",
          size: 12,
          color: "text-weak",
        }),
        ui.spacer({ key: "ysk-status-success-spacer" }),
        ui.text(formatTime(outcome.lastSuccessAt), {
          key: "ysk-status-success",
          size: 12,
          color: "text-base",
        }),
      ]),
    ]
    if (info.skip) {
      detailRows.push(
        ui.row({ key: "ysk-status-skip-row", w: "full", gap: 8, align: "center" }, [
          ui.text("Last skipped", {
            key: "ysk-status-skip-label",
            size: 12,
            color: "text-weak",
          }),
          ui.spacer({ key: "ysk-status-skip-spacer" }),
          ui.text(formatTime(outcome.lastSkipAt), {
            key: "ysk-status-skip",
            size: 12,
            color: "text-base",
          }),
        ]),
      )
    }
    if (info.failed) {
      detailRows.push(
        ui.text(`Last error: ${outcome.lastError ?? "unknown error"}`, {
          key: "ysk-status-error",
          size: 12,
          color: "status-warning",
          wrap: true,
        }),
      )
    }

    const children = [
      ui.row({ key: "ysk-status-head", w: "full", gap: 8, align: "center" }, [
        ui.icon(info.icon || "info", {
          key: "ysk-status-icon",
          size: 16,
          ...(info.tone ? { tone: info.tone } : { color: "icon-base" }),
        }),
        ui.text(TAG_YOU_SHOULD_KNOW, {
          key: "ysk-status-label",
          size: 13,
          weight: "semibold",
          color: "text-strong",
        }),
        ui.spacer({ key: "ysk-status-head-spacer" }),
        ui.badge({
          key: "ysk-status-badge",
          text: badge.text,
          variant: badge.variant,
        }),
      ]),
      ui.text(info.description, {
        key: "ysk-status-description",
        size: 12,
        color: "text-weak",
        wrap: true,
      }),
      ui.frame(
        {
          key: "ysk-status-details",
          direction: "col",
          w: "full",
          px: 10,
          py: 8,
          gap: 6,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
          radius: 8,
        },
        detailRows,
      ),
    ]

    if (state.lastCommand) {
      children.push(renderCommandNoticeFrame(state.lastCommand, "ysk-status"))
    }

    children.push(
      ui.text(
        state.afk
          ? "Run /ysk afk off when you are back."
          : "Use /ysk to inspect or change settings.",
        {
          key: "ysk-status-hint",
          size: 11,
          color: "text-weak",
          wrap: true,
        },
      ),
    )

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
