import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  InvalidAnswersError,
  NotFoundError,
  SlotTakenError,
  type BookingResult,
  type RescheduleInput,
  publicBookingResult,
} from "../services/booking.js";
import type { CreateBookingInput } from "../services/booking.js";
import type { AvailabilityRequest } from "../services/availability.js";
import type { PublicEventType, PublicEventTypeListItem } from "../services/public.js";
import type { Slot } from "@cadence/shared";
import {
  cancelBookingShape,
  createBookingShape,
  getAvailabilityShape,
  listEventTypesShape,
  rescheduleBookingShape,
} from "./schemas.js";

/** The subset of bound service closures the MCP tools call. Every member except
 *  `listPublicEventTypes` + `defaultOwnerSlug` already exists as a closure in
 *  `server.ts`; the `now` field of the service inputs is injected here, never by
 *  the client (so the client clock can't bypass minNotice / availability). */
export interface McpDeps {
  getAvailability(req: AvailabilityRequest): Promise<Slot[]>;
  createBooking(input: CreateBookingInput): Promise<BookingResult>;
  rescheduleBooking(token: string, next: RescheduleInput): Promise<BookingResult>;
  cancelBooking(token: string): Promise<void>;
  getPublicEventType(id: string): Promise<PublicEventType | null>;
  getPublicEventTypeBySlug(userSlug: string, eventSlug: string): Promise<PublicEventType | null>;
  /** List an owner's active event types in the invitee-facing allowlist shape. */
  listPublicEventTypes(userSlug: string): Promise<PublicEventTypeListItem[]>;
  /** Fallback owner slug used when a tool call omits `userSlug` (MCP_DEFAULT_OWNER_SLUG). */
  defaultOwnerSlug: string;
}

/** Wrap a JSON-serialisable result as a successful MCP tool result. */
function ok(result: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

/** Wrap an error payload as a failed MCP tool result (mirrors routes/bookings.ts). */
function fail(payload: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/** Run a tool body, mapping the known domain errors to `{ isError, ... }` results
 *  (SlotTakenError → slot_taken, NotFoundError → not_found, InvalidAnswersError →
 *  invalid_answers + issues). Unknown errors rethrow so the SDK returns a
 *  JSON-RPC protocol error. */
async function guard(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof SlotTakenError) return fail({ error: "slot_taken" });
    if (err instanceof NotFoundError) return fail({ error: "not_found" });
    if (err instanceof InvalidAnswersError) return fail({ error: "invalid_answers", issues: err.issues });
    throw err;
  }
}

/** Build a stateless `McpServer` exposing the five Cadence scheduling tools over
 *  the existing service layer. A fresh instance is created per request by the
 *  Fastify route (stateless streamable-HTTP). */
export function buildMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer(
    { name: "cadence", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  /** Resolve a target event type id from tool args: an explicit `eventTypeId`
   *  wins; otherwise resolve the `{ userSlug ?? defaultOwnerSlug, eventSlug }`
   *  pair via `getPublicEventTypeBySlug`, throwing NotFoundError if absent. */
  async function resolveEventTypeId(args: {
    eventTypeId?: string;
    userSlug?: string;
    eventSlug?: string;
  }): Promise<string> {
    if (args.eventTypeId) return args.eventTypeId;
    const userSlug = args.userSlug ?? deps.defaultOwnerSlug;
    const et = await deps.getPublicEventTypeBySlug(userSlug, args.eventSlug ?? "");
    if (!et) throw new NotFoundError("event type");
    return et.id;
  }

  server.registerTool(
    "list_event_types",
    {
      title: "List event types",
      description:
        "List the bookable event types (meeting templates) for a Cadence host. " +
        "Use this first to discover what can be booked and to obtain each event " +
        "type's id, slug, title and durationMinutes for the other tools. " +
        "Params: userSlug (optional — defaults to the configured host).",
      inputSchema: listEventTypesShape,
      annotations: { readOnlyHint: true },
    },
    async (args) =>
      guard(async () => ok(await deps.listPublicEventTypes(args.userSlug ?? deps.defaultOwnerSlug))),
  );

  server.registerTool(
    "get_availability",
    {
      title: "Get availability",
      description:
        "List open time slots for an event type within a date range. Use this " +
        "before create_booking to find a valid start/end. Identify the event type " +
        "with either eventTypeId or (userSlug, eventSlug). Params: rangeStart and " +
        "rangeEnd are ISO-8601 UTC bounds of the search window. Returns an array " +
        "of { start, end } slots in UTC.",
      inputSchema: getAvailabilityShape,
      annotations: { readOnlyHint: true },
    },
    async (args) =>
      guard(async () => {
        const eventTypeId = await resolveEventTypeId(args);
        const now = new Date().toISOString();
        const slots = await deps.getAvailability({
          eventTypeId,
          rangeStart: args.rangeStart,
          rangeEnd: args.rangeEnd,
          now,
        });
        return ok(slots);
      }),
  );

  server.registerTool(
    "create_booking",
    {
      title: "Create booking",
      description:
        "Book a time slot on a Cadence event type. Provide either eventTypeId or " +
        "(userSlug, eventSlug), plus start/end (ISO-8601 UTC from get_availability) " +
        "and invitee name/email/timezone. Optionally include notes and answers to " +
        "the event type's intake questions ([{ questionId, answer }]). Returns the " +
        "booking id plus rescheduleToken and cancelToken for later changes.",
      inputSchema: createBookingShape,
    },
    async (args) =>
      guard(async () => {
        const eventTypeId = await resolveEventTypeId(args);
        const now = new Date().toISOString();
        const result = await deps.createBooking({
          eventTypeId,
          start: args.start,
          end: args.end,
          inviteeName: args.inviteeName,
          inviteeEmail: args.inviteeEmail,
          inviteeTimezone: args.inviteeTimezone,
          notes: args.notes,
          answers: args.answers,
          now,
        });
        return ok(publicBookingResult(result));
      }),
  );

  server.registerTool(
    "reschedule_booking",
    {
      title: "Reschedule booking",
      description:
        "Move an existing booking to a new time. Provide the rescheduleToken " +
        "returned by create_booking plus the new start/end (ISO-8601 UTC from " +
        "get_availability). Returns the booking id and refreshed " +
        "rescheduleToken / cancelToken.",
      inputSchema: rescheduleBookingShape,
    },
    async (args) =>
      guard(async () => {
        const now = new Date().toISOString();
        const result = await deps.rescheduleBooking(args.rescheduleToken, {
          start: args.start,
          end: args.end,
          now,
        });
        return ok(publicBookingResult(result));
      }),
  );

  server.registerTool(
    "cancel_booking",
    {
      title: "Cancel booking",
      description:
        "Cancel an existing booking. Provide the cancelToken returned by " +
        "create_booking. Returns { cancelled: true } on success.",
      inputSchema: cancelBookingShape,
    },
    async (args) =>
      guard(async () => {
        await deps.cancelBooking(args.cancelToken);
        return ok({ cancelled: true });
      }),
  );

  return server;
}
