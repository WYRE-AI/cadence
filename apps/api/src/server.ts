import { Redis } from "ioredis";
import { buildApp } from "./app.js";
import {
  loadConfig,
  isEntraEnabled,
  isEntraAuthEnabled,
  isGoogleWorkspaceAuthEnabled,
  isCloudflareAccessEnabled,
  googleAuthAllowedDomains,
  cloudflareAllowedDomains,
  enabledAuthProviders,
} from "./config.js";
import { makeDb } from "./db.js";
import { RedisSlotHolder } from "./redis.js";
import { makeProviderResolver } from "./providers.js";
import { makeIdTokenVerifier, makeMsftTokenExchanger, makeMsftTokenRefresher } from "./auth/entra.js";
import { makeGoogleTokenExchanger } from "./auth/google.js";
import { getAvailability } from "./services/availability.js";
import { createBooking, cancelBooking, rescheduleBooking, type NotifyDeps } from "./services/booking.js";
import { getPublicEventType, getPublicEventTypeBySlug, listPublicEventTypesByOwnerSlug } from "./services/public.js";
import { getBookingByToken } from "./services/booking-lookup.js";
import { getPublicPoll, castBallot } from "./services/polls.js";
import { getPublicRoutingForm, evaluateRoutingForm } from "./services/routing.js";
import { recordPageView } from "./services/analytics.js";
import { BrandingService, brandingDefaultsFromEnv, syncBrandAtStartup } from "./services/branding.js";
import { BRAND_REFRESH_TIMEOUT_MS } from "./services/brand-refresh.js";
import { ResendEmailSender } from "./email.js";
import { ZoomMeetingLinkProvider } from "./zoom.js";
import { BullMqReminderScheduler } from "./reminders.js";
import { startReminderWorker } from "./worker.js";
import type { AuthDeps } from "./routes/auth.js";

const config = loadConfig();
const { db } = makeDb(config.DATABASE_URL);

const brandingDefaults = brandingDefaultsFromEnv(config);
const branding = new BrandingService(db, brandingDefaults);
await syncBrandAtStartup(branding);

const holder = new RedisSlotHolder(new Redis(config.REDIS_URL));
const bullConnection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const refresh = isEntraEnabled(config)
  ? makeMsftTokenRefresher({
      tenantId: config.ENTRA_TENANT_ID,
      clientId: config.ENTRA_CLIENT_ID,
      clientSecret: config.ENTRA_CLIENT_SECRET,
    })
  : async () => {
      throw new Error("Microsoft Entra token refresh is not configured");
    };
const resolve = makeProviderResolver(
  db,
  config.TOKEN_ENC_KEY,
  refresh,
  config.GOOGLE_CLIENT_ID
    ? { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET }
    : undefined,
);

// Fail-closed: the Zoom meeting-link provider is wired only when ALL THREE
// Server-to-Server OAuth values are set (mirrors the Google gating above).
// Unconfigured, a `zoom`-location booking still succeeds — just without a link.
const meetings =
  config.ZOOM_ACCOUNT_ID && config.ZOOM_CLIENT_ID && config.ZOOM_CLIENT_SECRET
    ? new ZoomMeetingLinkProvider({
        accountId: config.ZOOM_ACCOUNT_ID,
        clientId: config.ZOOM_CLIENT_ID,
        clientSecret: config.ZOOM_CLIENT_SECRET,
      })
    : undefined;

const emailSender = new ResendEmailSender({
  apiKey: config.RESEND_API_KEY,
  from: config.EMAIL_FROM,
  replyTo: config.EMAIL_REPLY_TO || undefined,
});
const reminderScheduler = new BullMqReminderScheduler(bullConnection);
const notify: NotifyDeps = {
  email: emailSender,
  reminders: reminderScheduler,
  publicBaseUrl: config.PUBLIC_BASE_URL,
  refreshBrand: async () => {
    await branding.syncEmailBrand({ timeoutMs: BRAND_REFRESH_TIMEOUT_MS });
  },
};

const authDeps: AuthDeps = {
  webBaseUrl: config.WEB_BASE_URL,
  sessionSecret: config.SESSION_SECRET,
  tokenEncKey: config.TOKEN_ENC_KEY,
  secureCookies: config.PUBLIC_BASE_URL.startsWith("https"),
  db,
  defaultProvider: enabledAuthProviders(config)[0],
  // Fail-closed: the Google Calendar connect callback is wired only when a client id is set.
  google: config.GOOGLE_CLIENT_ID
    ? {
        exchange: makeGoogleTokenExchanger({
          clientId: config.GOOGLE_CLIENT_ID,
          clientSecret: config.GOOGLE_CLIENT_SECRET,
          redirectUri: config.GOOGLE_REDIRECT_URI,
        }),
      }
    : undefined,
};

if (isEntraAuthEnabled(config)) {
  authDeps.entra = {
    tenantId: config.ENTRA_TENANT_ID,
    clientId: config.ENTRA_CLIENT_ID,
    redirectUri: config.ENTRA_REDIRECT_URI,
    exchange: makeMsftTokenExchanger({
      tenantId: config.ENTRA_TENANT_ID,
      clientId: config.ENTRA_CLIENT_ID,
      clientSecret: config.ENTRA_CLIENT_SECRET,
      redirectUri: config.ENTRA_REDIRECT_URI,
    }),
    verifyIdToken: makeIdTokenVerifier({
      tenantId: config.ENTRA_TENANT_ID,
      clientId: config.ENTRA_CLIENT_ID,
    }),
  };
}

if (isGoogleWorkspaceAuthEnabled(config)) {
  authDeps.googleWorkspace = {
    clientId: config.GOOGLE_AUTH_CLIENT_ID,
    clientSecret: config.GOOGLE_AUTH_CLIENT_SECRET,
    redirectUri: config.GOOGLE_AUTH_REDIRECT_URI,
    allowedDomains: googleAuthAllowedDomains(config),
  };
}

if (isCloudflareAccessEnabled(config)) {
  authDeps.cloudflare = {
    teamDomain: config.CF_ACCESS_TEAM_DOMAIN,
    aud: config.CF_ACCESS_AUD,
    allowedDomains: cloudflareAllowedDomains(config),
    autoExchange: true,
  };
}

const app = await buildApp({
  config,
  webDist: config.WEB_DIST || undefined,
  deps: {
    getAvailability: (req) => getAvailability(db, resolve, req),
    createBooking: (input) => createBooking(db, holder, resolve, input, notify, meetings),
    rescheduleBooking: (token, next) =>
      rescheduleBooking(db, holder, resolve, token, next, notify, meetings),
    cancelBooking: (token) => cancelBooking(db, resolve, token, notify),
    getBookingByToken: (token) => getBookingByToken(db, token),
    getPublicEventType: (id) => getPublicEventType(db, id),
    getPublicEventTypeBySlug: (userSlug, eventSlug) =>
      getPublicEventTypeBySlug(db, userSlug, eventSlug),
    recordPageView: (eventTypeId) => recordPageView(db, eventTypeId),
    getPublicPoll: (id) => getPublicPoll(db, id),
    castBallot: (pollId, ballot) => castBallot(db, pollId, ballot),
    getPublicRoutingForm: (userSlug, formSlug) => getPublicRoutingForm(db, userSlug, formSlug),
    evaluateRoutingForm: (userSlug, formSlug, answers) =>
      evaluateRoutingForm(db, userSlug, formSlug, answers),
  },
  authDeps,
  brandingDeps: {
    db,
    sessionSecret: config.SESSION_SECRET,
    branding,
  },
  calendarsDeps: {
    db,
    sessionSecret: config.SESSION_SECRET,
    googleClientId: config.GOOGLE_CLIENT_ID,
    googleRedirectUri: config.GOOGLE_REDIRECT_URI,
    secureCookies: config.PUBLIC_BASE_URL.startsWith("https"),
    tokenEncKey: config.TOKEN_ENC_KEY,
    zoomConfigured: meetings !== undefined,
  },
  adminDeps: {
    db,
    sessionSecret: config.SESSION_SECRET,
    // finalizePoll books through the SAME flow as public bookings (holds, EXCLUDE
    // backstop, calendar write, notifications).
    createBooking: (input) => createBooking(db, holder, resolve, input, notify, meetings),
    cancelBooking: (token) => cancelBooking(db, resolve, token, notify),
  },
  analyticsDeps: {
    db,
    sessionSecret: config.SESSION_SECRET,
  },
  // MCP tools reuse the SAME bound service closures as the public HTTP routes
  // (plus the public list service + default owner slug). Fails closed: the route
  // is not mounted unless MCP_SERVICE_TOKEN is set.
  mcp: {
    serviceToken: config.MCP_SERVICE_TOKEN,
    deps: {
      getAvailability: (req) => getAvailability(db, resolve, req),
      createBooking: (input) => createBooking(db, holder, resolve, input, notify, meetings),
      rescheduleBooking: (token, next) =>
        rescheduleBooking(db, holder, resolve, token, next, notify, meetings),
      cancelBooking: (token) => cancelBooking(db, resolve, token, notify),
      getPublicEventType: (id) => getPublicEventType(db, id),
      getPublicEventTypeBySlug: (userSlug, eventSlug) =>
        getPublicEventTypeBySlug(db, userSlug, eventSlug),
      listPublicEventTypes: (slug) => listPublicEventTypesByOwnerSlug(db, slug),
      defaultOwnerSlug: config.MCP_DEFAULT_OWNER_SLUG,
    },
  },
});
await app.listen({ port: config.PORT, host: "0.0.0.0" });
// eslint-disable-next-line no-console
console.log(`cadence api listening on :${config.PORT}`);
if (config.REDIS_URL) {
  startReminderWorker(bullConnection, db, emailSender, config.PUBLIC_BASE_URL, async () => {
    await branding.syncEmailBrand({ timeoutMs: BRAND_REFRESH_TIMEOUT_MS });
  });
  // eslint-disable-next-line no-console
  console.log("reminder worker started");
}
