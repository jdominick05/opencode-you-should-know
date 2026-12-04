// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import {
  answerAction,
  basicAuth,
  discoverService,
  formPayload,
} from "../mobile.js"

const SESSION = "ses_demo"
const PASSWORD = ["demo", "bridge", "pass"].join("-")
const NOTE = {
  line: "The release artifact is written before the test gate passes.",
  tag: "Heads up",
  explanation: "**Release order**\n- The artifact is written before the test gate.",
}

const state = {
  devices: [{ id: "demo-device" }],
  forms: [],
  formCancels: [],
  inboxCancels: [],
  answered: false,
}

async function body(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}

const server = http.createServer(async (request, response) => {
  if (request.headers.authorization !== basicAuth(PASSWORD)) {
    response.writeHead(401, { "content-type": "application/json" })
    response.end(JSON.stringify({ error: "unauthorized" }))
    return
  }

  const pathname = new URL(request.url, "http://127.0.0.1").pathname
  if (request.method === "GET" && pathname === "/api/experimental/push") {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: { settings: { paused: false }, devices: state.devices } }))
    return
  }

  if (request.method === "POST" && pathname === `/api/session/${SESSION}/form`) {
    const payload = JSON.parse(await body(request))
    const form = { id: "form_demo", ...payload }
    state.forms.push(form)
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify(form))
    return
  }

  if (request.method === "GET" && pathname === `/api/session/${SESSION}/form/form_demo`) {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(
      JSON.stringify({
        data: {
          id: "form_demo",
          sessionID: SESSION,
          title: "You should know",
          fields: [],
          state: { status: "answered", answer: { action: "know" } },
        },
      }),
    )
    return
  }

  if (request.method === "DELETE" && pathname === `/api/session/${SESSION}/form/form_demo`) {
    state.formCancels.push("form_demo")
    response.writeHead(204)
    response.end()
    return
  }

  if (request.method === "DELETE" && pathname === `/api/session/${SESSION}/inbox/item_demo`) {
    state.inboxCancels.push("item_demo")
    response.writeHead(204)
    response.end()
    return
  }

  response.writeHead(404, { "content-type": "application/json" })
  response.end(JSON.stringify({ error: "not found" }))
})

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
const url = `http://127.0.0.1:${address.port}`
const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ysk-mobile-demo-"))
const previous = process.env.XDG_STATE_HOME

try {
  const directory = path.join(root, "opencode")
  await fs.promises.mkdir(directory, { recursive: true })
  await fs.promises.writeFile(
    path.join(directory, "service-demo.json"),
    JSON.stringify({ url, password: PASSWORD }),
    "utf8",
  )
  process.env.XDG_STATE_HOME = root

  const client = await discoverService({ channel: "demo" })
  const push = await client.pushInfo()
  assert.equal(push.devices.length, 1, "a push device is registered")

  const created = await client.createForm(SESSION, formPayload(NOTE))
  assert.equal(created.id, "form_demo")
  assert.equal(created.fields[0].title, NOTE.tag)
  assert.equal(created.fields[0].description, NOTE.line)

  const formState = await client.getForm(SESSION, created.id)
  assert.equal(formState.status, "answered")
  assert.equal(answerAction(formState.answer), "know")

  await client.cancelForm(SESSION, created.id)
  await client.cancelInbox(SESSION, "item_demo")
  assert.deepEqual(state.formCancels, ["form_demo"])
  assert.deepEqual(state.inboxCancels, ["item_demo"])

  console.log(`push devices: ${push.devices.length}`)
  console.log(`form: ${created.id}, header=${created.fields[0].title}, answer=${formState.status}`)
  console.log("RESULT mobile ok")
} finally {
  if (previous === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previous
  await fs.promises.rm(root, { recursive: true, force: true })
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}
