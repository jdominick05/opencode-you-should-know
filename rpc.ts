// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { Rpc } from "@opencode/plugin/rpc"

/**
 * The small bridge the desktop GUI uses for actions that need the server
 * plugin's state. Reading the note itself goes through the session inbox.
 */
export const YskRpc = Rpc.define({
  id: "you-should-know",
  methods: {
    markKnown: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          line: { type: "string" },
        },
        required: ["sessionID", "line"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    status: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { checking: { type: "boolean" } },
        required: ["checking"],
        additionalProperties: false,
      },
    },
    presence: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
