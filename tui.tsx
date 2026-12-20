// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// CLI/TUI part. The server owns the observer, checks and storage; this part
// only reads YskRpc status, sends presence and calls the existing actions.
// It intentionally does not import the desktop `gui/` folder or any desktop/browser code.

import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { For, Show, createSignal, onCleanup } from "solid-js"
import { YskRpc } from "./rpc.ts"
import {
  TUI_ACTIONS,
  TUI_COMMAND_ID,
  TUI_PANEL,
  TUI_SLASH,
  notePrompt,
  noteView,
  runAction,
  shouldToastCommand,
  statusView,
} from "./tui-model.js"

const POLL_MS = 1500
const PRESENCE_MS = 30_000
const PRESENCE_THROTTLE_MS = 25_000

const presenceAt = new Map()

const ACTION_MESSAGES = {
  useful: "Note delivered to the agent; recorded as useful.",
  ask: "Note delivered to the agent.",
  known: "Recorded as known; the topic will not be offered again.",
  known_useful:
    "Recorded as known with a useful example; the topic will not be offered again.",
  not_useful: "Recorded as not useful.",
  dismiss: "Note dismissed without a verdict.",
}

function toast(context, message, variant = "info") {
  context.ui.toast.show({ title: "You should know", message, variant })
}

function rpcOptions(context, sessionID) {
  const session = context.data.session.get(sessionID)
  const directory =
    session?.location?.directory ??
    context.location?.directory ??
    context.data.location.default().directory
  return { location: { directory } }
}

async function heartbeat(context, sessionID, force = false) {
  const now = Date.now()
  const previous = presenceAt.get(sessionID) ?? 0
  if (!force && now - previous < PRESENCE_THROTTLE_MS) return
  presenceAt.set(sessionID, now)
  try {
    await context.client.rpc(YskRpc).presence({ sessionID }, rpcOptions(context, sessionID))
  } catch {
    // The server may be restarting; the next heartbeat retries.
  }
}

function createSessionStatus(context, sessionID) {
  const [status, setStatus] = createSignal(undefined)
  const [reachable, setReachable] = createSignal(false)
  const mountedAt = Date.now()
  let seenCommandId = ""
  let stopped = false
  let inFlight = false

  const refresh = async () => {
    if (stopped || inFlight) return
    inFlight = true
    try {
      const result = await context.client.rpc(YskRpc).status(
        { sessionID },
        rpcOptions(context, sessionID),
      )
      if (stopped) return
      const cmd = result?.lastCommand
      if (cmd?.id) {
        if (shouldToastCommand(cmd, seenCommandId, mountedAt)) {
          seenCommandId = cmd.id
          const variant = cmd.kind === "error" ? "error" : cmd.kind === "ok" ? "success" : "info"
          toast(context, cmd.summary || cmd.body, variant)
        } else if (!seenCommandId) {
          seenCommandId = cmd.id
        }
      }
      setStatus(result)
      setReachable(true)
    } catch {
      // Keep the last note visible while the server is unreachable, but stop
      // claiming a live heartbeat until a poll succeeds again.
      if (!stopped) setReachable(false)
    } finally {
      inFlight = false
    }
  }

  const beat = () => heartbeat(context, sessionID)

  void beat()
  void refresh()
  const poll = setInterval(() => void refresh(), POLL_MS)
  const presence = setInterval(() => void beat(), PRESENCE_MS)

  onCleanup(() => {
    stopped = true
    clearInterval(poll)
    clearInterval(presence)
  })

  return {
    status,
    reachable,
    refresh,
    view: () => statusView(status(), reachable()),
  }
}

function ComposerStatus(props: { sessionID: string }) {
  const context = usePlugin()
  const session = createSessionStatus(context, props.sessionID)
  const label = () => {
    const view = session.view()
    return view.kind === "note" ? `${view.label} - /${TUI_SLASH} to act` : view.label
  }

  return (
    <box flexDirection="row">
      <text fg={context.theme.text.base}>{label()}</text>
    </box>
  )
}

function NotePanel(props: { panel: any }) {
  const context = usePlugin()
  const session = createSessionStatus(context, props.panel.sessionID)
  const [busy, setBusy] = createSignal(false)
  const note = () => session.status()?.note
  const view = () => session.view()

  const act = async (action) => {
    const current = note()
    if (!current?.line) {
      toast(context, "No note is pending.")
      return
    }

    let question = ""
    if (action === "ask") {
      setBusy(true)
      const answer = await context.ui.dialog.prompt({
        title: "Ask agent",
        description: "Add a question, or leave it empty to ask for an explanation.",
        placeholder: "What should I verify?",
      })
      if (answer === undefined) {
        setBusy(false)
        props.panel.focus()
        return
      }
      question = answer
      props.panel.focus()
    } else {
      setBusy(true)
    }

    try {
      const result = await runAction(action, current, {
        deliver: async (currentNote) => {
          await context.client.session.prompt({
            sessionID: props.panel.sessionID,
            text: notePrompt(currentNote, question),
          })
        },
        markKnown: async (currentNote) => {
          await context.client.rpc(YskRpc).markKnown(
            {
              sessionID: props.panel.sessionID,
              line: currentNote.line,
            },
            rpcOptions(context, props.panel.sessionID),
          )
        },
        clear: async (currentNote, verdict) => {
          await context.client.rpc(YskRpc).dismiss(
            {
              sessionID: props.panel.sessionID,
              line: currentNote.line,
              ...(verdict ? { verdict } : {}),
            },
            rpcOptions(context, props.panel.sessionID),
          )
        },
      })
      toast(context, ACTION_MESSAGES[action] ?? `Done: ${result.steps.join(", ")}`, "success")
      await session.refresh()
    } catch (error) {
      // A failed delivery or feedback write leaves the note pending so the
      // person can retry it.
      toast(context, String(error), "error")
    } finally {
      setBusy(false)
      props.panel.focus()
    }
  }

  context.keymap.layer(() => ({
    mode: "global",
    enabled: () => props.panel.name === TUI_PANEL,
    commands: TUI_ACTIONS.map((action) => ({
      id: `${TUI_COMMAND_ID}.${action.id}`,
      title: `${action.label} (You should know)`,
      description: action.description,
      group: "You should know",
      bind: action.key,
      enabled: () =>
        !busy() && props.panel.name === TUI_PANEL && Boolean(String(note()?.line ?? "").trim()),
      run: () => void act(action.id),
    })),
  }))

  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} gap={1}>
      <text fg={context.theme.text.base}>You should know</text>
      <text fg={context.theme.text.base}>{view().label}</text>
      <text fg={context.theme.text.base}>{view().title}</text>
      <Show when={session.status()?.afk === true}>
        <text fg={context.theme.text.base}>
          AFK mode: on (notes go straight to the main agent; run /ysk afk off when back)
        </text>
      </Show>
      <Show when={session.status()?.lastCommand}>
        {(cmd) => (
          <>
            <text fg={context.theme.text.base}>Last /ysk command</text>
            <text fg={context.theme.text.base}>{cmd().body}</text>
          </>
        )}
      </Show>

      <Show
        when={note()}
        fallback={
          <text fg={context.theme.text.base}>
            No note is pending. The observer checks at the end of a turn; /{TUI_SLASH} opens this
            panel.
          </text>
        }
      >
        {(current) => {
          const shown = () => noteView(current())
          return (
            <>
              <text fg={context.theme.text.base}>{shown().tag}</text>
              <text fg={context.theme.text.base}>{shown().title}</text>
              <text fg={context.theme.text.base}>{shown().line}</text>
              <Show when={shown().basis}>
                <text fg={context.theme.text.base}>{shown().basis}</text>
              </Show>
              <text fg={context.theme.text.base}>
                {shown().explanation || "No explanation was provided."}
              </text>
              <text fg={context.theme.text.base}>Actions</text>
              <For each={TUI_ACTIONS}>
                {(action) => (
                  <text fg={context.theme.text.base}>
                    {action.key}  {action.label} - {action.description}
                  </text>
                )}
              </For>
              <Show when={busy()}>
                <text fg={context.theme.text.base}>Working...</text>
              </Show>
            </>
          )
        }}
      </Show>

      <text fg={context.theme.text.base}>Esc closes the panel; /{TUI_SLASH} opens it again.</text>
    </box>
  )
}

function openPanel(context) {
  if (context.ui.panel.open(TUI_PANEL)) return
  toast(context, `Open a session first, then run /${TUI_SLASH}.`, "info")
}

export default Plugin.define({
  id: "you-should-know.tui",
  setup(context) {
    const cleanups = [
      context.ui.slot({
        append: "session.panel",
        render: (panel) => (
          <Show when={panel.name === TUI_PANEL}>
            <NotePanel panel={panel} />
          </Show>
        ),
      }),
      context.ui.slot({
        append: "session.composer.top",
        render: (input) => <ComposerStatus sessionID={input.sessionID} />,
      }),
    ]

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: TUI_COMMAND_ID,
          title: "You should know: open note panel",
          description: "Show the observer status, the pending note and its actions.",
          group: "You should know",
          palette: true,
          slash: { name: TUI_SLASH, aliases: ["ysk-note"] },
          suggested: true,
          run: () => openPanel(context),
        },
      ],
    }))

    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  },
})
