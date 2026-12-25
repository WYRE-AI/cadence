import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { loadConfig, type Config } from "./config.js";
import { registerStatic } from "./static.js";
import { healthRoutes } from "./routes/health.js";
import { adminRoutes, type AdminDeps } from "./routes/admin.js";
import { analyticsRoutes, type AnalyticsDeps } from "./routes/analytics.js";
import { authRoutes, type AuthDeps } from "./routes/auth.js";
import { brandingRoutes, type BrandingDeps } from "./routes/branding.js";
import { calendarsRoutes, type CalendarsDeps } from "./routes/calendars.js";
import { adminCsrfOrigins, isMutatingAdminRequest, mutatingAdminOriginAllowed } from "./auth/csrf.js";
import { availabilityRoutes } from "./routes/availability.js";
import { bookingRoutes } from "./routes/bookings.js";
import { eventTypeRoutes } from "./routes/event-types.js";
import { pollRoutes } from "./routes/polls.js";
import { routingRoutes } from "./routes/routing.js";
import { registerMcpRoute } from "./mcp/route.js";
import type { McpDeps } from "./mcp/server.js";
import type { AvailabilityRequest } from "./services/availability.js";
import type { CreateBookingInput, BookingResult, RescheduleInput } from "./services/booking.js";
import type { PublicEventType } from "./services/public.js";
import type { PublicBookingForReschedule } from "./services/booking-lookup.js";
import type { PublicPoll } from "./services/polls.js";
import type { BallotInput } from "./schemas/polls.js";
import type { AnswerInput, PublicRoutingForm, RoutingResult, Slot } from "@cadence/shared";

export interface AppDeps {
  getAvailability(req: AvailabilityRequest): Promise<Slot[]>;
  createBooking(input: CreateBookingInput): Promise<BookingResult>;
  rescheduleBooking(token: string, next: RescheduleInput): Promise<BookingResult>;
  cancelBooking(token: string): Promise<void>;
  getBookingByToken(token: string): Promise<PublicBookingForReschedule | null>;
  getPublicEventType(id: string): Promise<PublicEventType | null>;
  getPublicEventTypeBySlug(userSlug: string, eventSlug: string): Promise<PublicEventType | null>;
  /** Record a booking-page view; false = unknown/inactive event type (route 404s). */
  recordPageView(eventTypeId: string): Promise<boolean>;
  getPublicPoll(id: string): Promise<PublicPoll | null>;
  castBallot(pollId: string, ballot: BallotInput): Promise<void>;
  getPublicRoutingForm(userSlug: string, formSlug: string): Promise<PublicRoutingForm | null>;
  evaluateRoutingForm(userSlug: string, formSlug: string, answers: AnswerInput[]): Promise<RoutingResult | null>;
}

export interface BuildOptions {
  config?: Config;
  skipDb?: boolean;
  deps?: AppDeps;
  authDeps?: AuthDeps;
  adminDeps?: AdminDeps;
  analyticsDeps?: AnalyticsDeps;
  calendarsDeps?: CalendarsDeps;
  brandingDeps?: BrandingDeps;
  mcp?: { deps: McpDeps; serviceToken: string };
  webDist?: string;
}

export async function buildApp(opts: BuildOptions = {}): Promise<FastifyInstance> {
  const config = opts.config ?? loadConfig();
  const app = Fastify({ logger: false });

  // Public error hygiene: several routes (e.g. GET /v1/availability) are
  // unauthenticated, and Fastify's default handler serializes internal error
  // messages ("no calendar account for host <uuid>", db errors, …) to anonymous
  // callers. Intentional error replies (reply.code(...).send in routes) never
  // reach this handler; errors Fastify itself classifies as client errors
  // (rate-limit 429s, malformed-JSON 400s, …) keep their default shape. Only
  // the unhandled fallback changes: log the real error, return a generic 500.
  app.setErrorHandler<Error & { statusCode?: number }>((err, req, reply) => {
    if (err.statusCode !== undefined && err.statusCode < 500) {
      return reply.code(err.statusCode).send(err);
    }
    console.error(`[http] unhandled error on ${req.method} ${req.url}`, err);
    return reply.code(500).send({ error: "internal_error" });
  });

  await app.register(cors, { origin: true });
  await app.register(rateLimit, { max: 100, timeWindow: "1 minute" });
  await app.register(cookie, { secret: config.SESSION_SECRET });
  app.decorate("config", config);
  await app.register(healthRoutes);

  // CSRF defense-in-depth on mutating /v1/admin/* (SameSite=Lax cookies remain primary).
  const csrfOrigins = adminCsrfOrigins(config);
  app.addHook("preHandler", async (req, reply) => {
    if (!isMutatingAdminRequest(req)) return;
    if (!mutatingAdminOriginAllowed(req, csrfOrigins)) {
      return reply.code(403).send({ error: "forbidden_origin" });
    }
  });

  if (opts.deps) {
    app.decorate("deps", opts.deps);
    await app.register(availabilityRoutes);
    await app.register(bookingRoutes);
    await app.register(eventTypeRoutes);
    await app.register(pollRoutes);
    await app.register(routingRoutes);
  }

  // Fail-closed: mount the MCP route only when a service token is configured.
  if (opts.mcp?.serviceToken) await registerMcpRoute(app, opts.mcp);

  if (opts.authDeps) await app.register(async (a) => authRoutes(a, opts.authDeps!));
  if (opts.brandingDeps) await app.register(async (a) => brandingRoutes(a, opts.brandingDeps!));
  if (opts.adminDeps) await app.register(async (a) => adminRoutes(a, opts.adminDeps!));
  if (opts.analyticsDeps) await app.register(async (a) => analyticsRoutes(a, opts.analyticsDeps!));
  if (opts.calendarsDeps) await app.register(async (a) => calendarsRoutes(a, opts.calendarsDeps!));

  if (opts.webDist) await registerStatic(app, opts.webDist);

  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    config: Config;
    deps: AppDeps;
  }
}
