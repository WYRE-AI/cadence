import { describe, it, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { SlotTakenError, type BookingResult } from "../src/services/booking.js";
import type { McpDeps } from "../src/mcp/server.js";
import type { Slot } from "@cadence/shared";
import type { PublicEventType, PublicEventTypeListItem } from "../src/services/public.js";

/** ---------------------------------------------------------------------------
 *  Containerless MCP test.
 *
 *  The /mcp route depends ONLY on the `McpDeps` closures (not Postgres/Redis), so
 *  we drive the real `@modelcontextprotocol/sdk` stateless streamable-HTTP
 *  transport with fake deps — fully local, no Docker.
 *
 *  Transport behaviour that this test pins down (SDK 1.29.0, stateless mode where
 *  `sessionIdGenerator: undefined`):
 *    - Each POST /mcp builds a FRESH McpServer + transport, so there is no
 *      cross-request session. In stateless mode `validateSession` short-circuits
 *      (no session id is required and `_initialized` is never checked), so a bare
 *      `tools/list` / `tools/call` POST is accepted WITHOUT a prior `initialize`
 *      on the same instance — every POST is self-contained.
 *    - An `initialize` POST still succeeds and performs the version handshake; no
 *      `Mcp-Session-Id` response header is set in stateless mode.
 *    - Responses are SSE by default (`Content-Type: text/event-stream`): the
 *      JSON-RPC payload arrives as `data: {json}` lines, which `parseSse` extracts.
 *    - The POST `Accept` header MUST list BOTH `application/json` and
 *      `text/event-stream`, else the SDK returns 406.
 * ------------------------------------------------------------------------- */

const TOKEN = "test-token";

/** Sentinel start time that the fake `createBooking` treats as a taken slot. */
const TAKEN_START = "2025-01-01T00:00:00.000Z";

const CANNED_EVENT_TYPE: PublicEventTypeListItem = {
  id: "11111111-1111-1111-1111-111111111111",
  slug: "intro",
  title: "Intro Call",
  description: "A quick intro",
  durationMinutes: 30,
  location: { type: "phone" },
};

const CANNED_SLOTS: Slot[] = [
  { start: "2025-06-16T09:00:00.000Z", end: "2025-06-16T09:30:00.000Z", hostIds: ["host-1"] },
];

const CANNED_BOOKING: BookingResult = {
  id: "22222222-2222-2222-2222-222222222222",
  rescheduleToken: "resched-tok",
  cancelToken: "cancel-tok",
  hostIds: ["host-1"],
};

const CANNED_RESCHEDULE: BookingResult = {
  id: "22222222-2222-2222-2222-222222222222",
  rescheduleToken: "resched-tok-2",
  cancelToken: "cancel-tok-2",
  hostIds: ["host-1"],
};

/** A minimal `PublicEventType` so slug resolution returns the canned id. */
const CANNED_PUBLIC_EVENT_TYPE: PublicEventType = {
  id: CANNED_EVENT_TYPE.id,
  slug: CANNED_EVENT_TYPE.slug,
  title: CANNED_EVENT_TYPE.title,
  description: CANNED_EVENT_TYPE.description,
  durationMinutes: CANNED_EVENT_TYPE.durationMinutes,
  location: CANNED_EVENT_TYPE.location,
  questions: [],
  redirectUrl: null,
};

function fakeDeps(): McpDeps {
  return {
    listPublicEventTypes: async () => [CANNED_EVENT_TYPE],
    getPublicEventType: async () => CANNED_PUBLIC_EVENT_TYPE,
    getPublicEventTypeBySlug: async () => CANNED_PUBLIC_EVENT_TYPE,
    recordPageView: async () => false,
    getAvailability: async () => CANNED_SLOTS,
    createBooking: async (input) => {
      if (input.start === TAKEN_START) throw new SlotTakenError();
      return CANNED_BOOKING;
    },
    rescheduleBooking: async () => CANNED_RESCHEDULE,
    cancelBooking: async () => {},
    defaultOwnerSlug: "alice",
  };
}

function makeApp(): Promise<FastifyInstance> {
  return buildApp({
    config: loadConfig({}),
    mcp: { serviceToken: TOKEN, deps: fakeDeps() },
  });
}

const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  authorization: `Bearer ${TOKEN}`,
};

let nextId = 1;

interface JsonRpcResult {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Extract the JSON-RPC payload(s) out of an SSE response body. The SDK writes
 *  `event: message\n` + `data: {json}\n\n` frames; we collect every `data:` line
 *  that parses as JSON. */
function parseSse(body: string): JsonRpcResult[] {
  const out: JsonRpcResult[] = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trimEnd();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice("data:".length).trim();
    if (!payload) continue;
    try {
      out.push(JSON.parse(payload) as JsonRpcResult);
    } catch {
      // non-JSON data line (e.g. priming/keepalive) — ignore.
    }
  }
  return out;
}

/** POST one JSON-RPC message to /mcp and return { statusCode, message }. The
 *  message is the FIRST JSON-RPC payload parsed out of the (SSE) body. */
async function rpc(
  app: FastifyInstance,
  method: string,
  params: unknown,
  headers: Record<string, string> = MCP_HEADERS,
): Promise<{ statusCode: number; message: JsonRpcResult | undefined; raw: string }> {
  const id = nextId++;
  const res = await app.inject({
    method: "POST",
    url: "/mcp",
    headers,
    payload: { jsonrpc: "2.0", id, method, params },
  });
  const messages = parseSse(res.body);
  return { statusCode: res.statusCode, message: messages[0], raw: res.body };
}

const INIT_PARAMS = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "cadence-test", version: "1.0.0" },
};

/** A standalone `tools/call`. In stateless mode the SDK accepts this on a fresh
 *  per-request transport with no prior `initialize`. */
async function callTool(
  app: FastifyInstance,
  name: string,
  args: unknown,
): Promise<{ statusCode: number; result: { isError?: boolean; content: { type: string; text: string }[] } }> {
  const { statusCode, message } = await rpc(app, "tools/call", { name, arguments: args });
  return { statusCode, result: message?.result as { isError?: boolean; content: { type: string; text: string }[] } };
}

/** Parse the JSON text payload of a successful tool result's first content block. */
function toolJson(result: { content: { type: string; text: string }[] }): unknown {
  return JSON.parse(result.content[0]!.text);
}

describe("MCP streamable-HTTP route (containerless, fake deps)", () => {
  it("rejects POST /mcp with a missing bearer token (401)", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
    await app.close();
  });

  it("rejects POST /mcp with an incorrect bearer token (401)", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer wrong-token",
      },
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("completes the initialize handshake (no session id in stateless mode)", async () => {
    const app = await makeApp();
    const { statusCode, message, raw } = await rpc(app, "initialize", INIT_PARAMS);
    expect(statusCode).toBe(200);
    expect(message?.error).toBeUndefined();
    const result = message?.result as {
      protocolVersion: string;
      serverInfo: { name: string; version: string };
      capabilities: { tools?: unknown };
    };
    expect(result.serverInfo.name).toBe("cadence");
    expect(result.capabilities.tools).toBeDefined();
    // SDK negotiates a supported protocol version back.
    expect(typeof result.protocolVersion).toBe("string");
    // Stateless transport: the SDK echoes the handshake but never sets a session id.
    expect(raw).not.toContain("mcp-session-id");
    await app.close();
  });

  it("lists exactly the five Cadence scheduling tools", async () => {
    const app = await makeApp();
    const { statusCode, message } = await rpc(app, "tools/list", {});
    expect(statusCode).toBe(200);
    const tools = (message?.result as { tools: { name: string }[] }).tools;
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ["cancel_booking", "create_booking", "get_availability", "list_event_types", "reschedule_booking"],
    );
    expect(tools).toHaveLength(5);
    await app.close();
  });

  it("tools/call list_event_types returns the canned event type", async () => {
    const app = await makeApp();
    const { statusCode, result } = await callTool(app, "list_event_types", {});
    expect(statusCode).toBe(200);
    expect(result.isError).toBeFalsy();
    expect(toolJson(result)).toEqual([CANNED_EVENT_TYPE]);
    await app.close();
  });

  it("tools/call get_availability returns the canned slots (resolving by slug)", async () => {
    const app = await makeApp();
    const { statusCode, result } = await callTool(app, "get_availability", {
      userSlug: "alice",
      eventSlug: "intro",
      rangeStart: "2025-06-16T00:00:00.000Z",
      rangeEnd: "2025-06-17T00:00:00.000Z",
    });
    expect(statusCode).toBe(200);
    expect(result.isError).toBeFalsy();
    expect(toolJson(result)).toEqual(CANNED_SLOTS);
    await app.close();
  });

  it("tools/call create_booking returns the booking tokens", async () => {
    const app = await makeApp();
    const { statusCode, result } = await callTool(app, "create_booking", {
      eventTypeId: CANNED_EVENT_TYPE.id,
      start: "2025-06-16T09:00:00.000Z",
      end: "2025-06-16T09:30:00.000Z",
      inviteeName: "Guest",
      inviteeEmail: "guest@example.com",
      inviteeTimezone: "UTC",
    });
    expect(statusCode).toBe(200);
    expect(result.isError).toBeFalsy();
    expect(toolJson(result)).toEqual(CANNED_BOOKING);
    await app.close();
  });

  it("tools/call create_booking on a taken slot maps SlotTakenError to slot_taken", async () => {
    const app = await makeApp();
    const { statusCode, result } = await callTool(app, "create_booking", {
      eventTypeId: CANNED_EVENT_TYPE.id,
      start: TAKEN_START,
      end: "2025-01-01T00:30:00.000Z",
      inviteeName: "Guest",
      inviteeEmail: "guest@example.com",
      inviteeTimezone: "UTC",
    });
    expect(statusCode).toBe(200);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('{"error":"slot_taken"}');
    expect(toolJson(result)).toEqual({ error: "slot_taken" });
    await app.close();
  });

  it("tools/call reschedule_booking succeeds and returns refreshed tokens", async () => {
    const app = await makeApp();
    const { statusCode, result } = await callTool(app, "reschedule_booking", {
      rescheduleToken: "resched-tok",
      start: "2025-06-16T10:00:00.000Z",
      end: "2025-06-16T10:30:00.000Z",
    });
    expect(statusCode).toBe(200);
    expect(result.isError).toBeFalsy();
    expect(toolJson(result)).toEqual(CANNED_RESCHEDULE);
    await app.close();
  });

  it("tools/call cancel_booking succeeds", async () => {
    const app = await makeApp();
    const { statusCode, result } = await callTool(app, "cancel_booking", { cancelToken: "cancel-tok" });
    expect(statusCode).toBe(200);
    expect(result.isError).toBeFalsy();
    expect(toolJson(result)).toEqual({ cancelled: true });
    await app.close();
  });
});
