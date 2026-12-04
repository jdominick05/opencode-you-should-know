// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { ComposerPill, Plugin, createKeyed, usePlugin } from "@opencode/plugin/gui"
import { Show, createSignal, onCleanup } from "solid-js"
import { pillFor } from "./lib.js"
import { YskRpc } from "./rpc.ts"

const SOURCE = "you-should-know"

type YskMeta = {
  source?: string
  tag?: string
  line?: string
  explanation?: string
}

type FoundNote = {
  item: any
  meta: YskMeta
}

function noteOf(session: any): FoundNote | undefined {
  const items = session?.server?.data?.session?.pending?.list(session.id) ?? []
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item?.type !== "synthetic") continue
    const meta = item.payload?.metadata as YskMeta | undefined
    if (meta?.source === SOURCE && typeof meta.line === "string" && meta.line) {
      return { item, meta }
    }
  }
  return undefined
}

function newID(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `ysk-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}

function NoteCard(props: { session: any; close: () => void }) {
  const ctx = usePlugin()
  const found = () => noteOf(props.session)
  const meta = () => found()?.meta
  const [busy, setBusy] = createSignal(false)

  const cancel = async () => {
    const note = found()
    if (!note) return
    await props.session.server.client.session.inbox.cancel({
      sessionID: props.session.id,
      inboxID: note.item.id,
    })
  }

  const dismiss = async () => {
    setBusy(true)
    try {
      await cancel()
    } catch (error) {
      ctx.toast.show({ title: "You should know", message: String(error), variant: "error" })
    } finally {
      setBusy(false)
      props.close()
    }
  }

  const known = async () => {
    const note = found()
    if (!note) return
    setBusy(true)
    try {
      await (props.session.server.client as any).rpc(YskRpc).markKnown({
        sessionID: props.session.id,
        line: note.meta.line!,
      })
      await cancel()
    } catch (error) {
      ctx.toast.show({ title: "You should know", message: String(error), variant: "error" })
    } finally {
      setBusy(false)
      props.close()
    }
  }

  const ask = () => {
    const note = found()
    const screen = ctx.screen.current()
    if (!note || !screen) return

    const tag = note.meta.tag ?? "You should know"
    screen.composer.attach({
      type: "note",
      origin: ctx.id,
      commentID: newID(),
      label: tag,
      title: note.meta.line,
      subtitle: "Side observer",
      icon: "info",
      subject: `${tag}: ${note.meta.line}\n\n${note.meta.explanation ?? ""}`.trim(),
      comment: "",
    })
    screen.composer.focus()
    void cancel().catch(() => {})
    props.close()
  }

  return (
    <Show
      when={meta()}
      fallback={
        <div style={{ display: "flex", "align-items": "flex-start", gap: "9px", padding: "2px 0" }}>
          <ctx.ui.Icon name="info" size="normal" />
          <div style={{ flex: 1, "min-width": 0, "font-size": "13px", opacity: 0.7 }}>
            Checking this session for something you should know…
          </div>
        </div>
      }
    >
      {(m) => (
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "10px",
            padding: "2px 0",
          }}
        >
          <div style={{ display: "flex", "align-items": "flex-start", gap: "9px" }}>
            <ctx.ui.Icon name={m().tag === "Heads up" ? "warning" : "info"} size="normal" />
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
                {m().tag ?? "You should know"}
              </div>
              <div
                style={{
                  "font-size": "14px",
                  "font-weight": 600,
                  "line-height": 1.35,
                  "margin-top": "3px",
                }}
              >
                {m().line}
              </div>
            </div>
            <ctx.ui.IconButton icon="close" label="Close" size="small" onClick={props.close} />
          </div>

          <Show when={m().explanation}>
            <ctx.ui.Markdown text={m().explanation!} />
          </Show>

          <div
            style={{
              display: "flex",
              gap: "8px",
              "justify-content": "flex-end",
              "flex-wrap": "wrap",
            }}
          >
            <ctx.ui.Button size="small" variant="ghost" disabled={busy()} onClick={dismiss}>
              Dismiss
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={known}>
              Knew this
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="contrast" disabled={busy()} onClick={ask}>
              Ask agent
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

    createKeyed(
      () => ctx.sessions.current(),
      (session) => {
        let alive = true
        let inFlight = false
        const key = session.key

        const tick = async () => {
          if (!alive || inFlight) return
          inFlight = true
          try {
            // Ask the session's own server; a mounted session can live on a
            // different server than the desktop app's built-in one.
            const result = await session.server.client.rpc(YskRpc).status({ sessionID: session.id })
            if (alive) {
              setChecking((previous) => ({ ...previous, [key]: Boolean(result?.checking) }))
            }
          } catch {
            // The server may be restarting; the next tick retries.
          } finally {
            inFlight = false
          }
        }

        void tick()
        const timer = setInterval(tick, 1500)

        // Tell the server this session is mounted on the desktop. It suppresses
        // the duplicate mobile form and keeps the desktop pill/card instead.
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
        })
      },
      { equals: (previous, next) => previous.key === next.key },
    )

    ctx.add(ComposerPill, {
      id: "note",
      order: -10,
      show: (input) => pillFor(noteOf(input.session)?.meta, checking()[input.session.key]),
      menu: (input) => <NoteCard session={input.session} close={input.close} />,
    })
  },
})
