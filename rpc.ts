// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { Rpc } from "@opencode/plugin/rpc"

/**
 * The small bridge the desktop GUI uses for actions that need the server
 * plugin's state. A desktop note is plugin-owned and read through `status`;
 * the GUI never waits for the session inbox to deliver it.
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
        properties: {
          checking: { type: "boolean" },
          enabled: { type: "boolean" },
          eligible: { type: "boolean" },
          afk: { type: "boolean" },
          failures: { type: "number" },
          skips: { type: "number" },
          lastSuccessAt: { type: "number" },
          lastErrorAt: { type: "number" },
          lastError: { type: "string" },
          lastSkipAt: { type: "number" },
          skipReason: { type: "string", enum: ["no-context", "no-model"] },
          lastCommand: {
            type: "object",
            properties: {
              id: { type: "string" },
              summary: { type: "string" },
              body: { type: "string" },
              kind: { type: "string", enum: ["ok", "error", "info"] },
              at: { type: "number" },
            },
            required: ["id", "summary", "body", "kind", "at"],
            additionalProperties: false,
          },
          note: {
            type: "object",
            properties: {
              tag: { type: "string" },
              line: { type: "string" },
              explanation: { type: "string" },
              basedOnAt: { type: "number" },
            },
            required: ["tag", "line"],
            additionalProperties: false,
          },
        },
        required: ["checking", "enabled", "eligible", "failures", "skips"],
        additionalProperties: false,
      },
    },
    dismiss: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          line: { type: "string" },
          verdict: { type: "string", enum: ["useful", "not_useful", "known_useful"] },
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
