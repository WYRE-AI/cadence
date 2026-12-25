import { Client } from "@microsoft/microsoft-graph-client";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import { GraphProvider } from "@cadence/provider-graph";
import { GoogleProvider } from "@cadence/provider-google";
import { CalDavProvider } from "@cadence/provider-caldav";
import type { CalendarProvider, ExternalRef } from "@cadence/shared";
import type { Db, ProviderResolver } from "./db.js";
import { decryptToken, encryptToken } from "./crypto.js";
import { makeGoogleRefresher } from "./auth/google.js";
import type { TokenSet } from "./auth/entra.js";

interface TokenEnvelope { accessToken: string; refreshToken: string; expiresAt: number }

/**
 * The CalDAV "token" is not an OAuth token but an encrypted app-password envelope.
 * Held only to build the provider; the appPassword is never logged or returned.
 */
interface CalDavEnvelope { serverUrl: string; username: string; appPassword: string; calendarUrl: string }

/** Refresh ~60s before actual expiry to avoid edge races. */
const SKEW_MS = 60_000;

export type TokenRefresher = (refreshToken: string) => Promise<TokenSet>;

/** Google OAuth client credentials used to build a per-account token refresher. */
export interface GoogleResolverConfig {
  clientId: string;
  clientSecret: string;
}

/** What a resolved account yields: the provider plus the credentials a call needs. */
export interface ResolvedProvider {
  provider: CalendarProvider;
  externalId: string;
  accessToken: string;
}

/**
 * The resolver is a callable `(hostId)` — the availability path's primary-account
 * lookup — with an attached `resolveForRef(ref)` for provider-AWARE deletes/updates
 * (routes by `ref.provider` to the account the event was actually created on).
 */
export type ProviderResolverWithRef = ProviderResolver & {
  resolveForRef(ref: ExternalRef): Promise<ResolvedProvider>;
};

type CalendarAccountRow = typeof schema.calendarAccounts.$inferSelect;

/**
 * Pick the host's primary calendar account. Falls back to the oldest account
 * (deterministic by created_at, then id) when none is flagged primary, so a
 * host with a single (pre-`is_primary`) account still resolves.
 */
function pickPrimary(accounts: CalendarAccountRow[]): CalendarAccountRow | undefined {
  const primary = accounts.find((a) => a.isPrimary);
  if (primary) return primary;
  return [...accounts].sort((a, b) => {
    const at = a.createdAt?.getTime() ?? 0;
    const bt = b.createdAt?.getTime() ?? 0;
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  })[0];
}

export function makeProviderResolver(
  db: Db,
  encKey: string,
  refresh?: TokenRefresher,
  googleConfig?: GoogleResolverConfig,
): ProviderResolverWithRef {
  /**
   * Decrypt the stored token envelope, refresh it when near expiry (re-persisting
   * the new envelope), and build the provider for the account's `provider` kind.
   * `m365` uses the injected Microsoft refresher; `google` uses a refresher built
   * from `googleConfig`. Shared by the primary-account path and `resolveForRef`.
   */
  async function buildForAccount(acct: CalendarAccountRow): Promise<ResolvedProvider> {
    // CalDAV stores an app-password envelope, NOT an OAuth token — branch cleanly
    // so it never enters the decrypt-OAuth-envelope / refresh path below.
    if (acct.provider === "caldav") {
      const env = JSON.parse(decryptToken(acct.tokensEncrypted, encKey)) as CalDavEnvelope;
      const provider = new CalDavProvider({
        serverUrl: env.serverUrl,
        username: env.username,
        appPassword: env.appPassword,
        calendarUrl: env.calendarUrl,
      });
      // CalDAV closes over its own creds; ResolvedProvider.accessToken is unused
      // for it (and must never carry the app password).
      return { provider, externalId: acct.externalId, accessToken: "" };
    }

    let env = JSON.parse(decryptToken(acct.tokensEncrypted, encKey)) as TokenEnvelope;

    const refresher = refresherFor(acct.provider);
    if (refresher && env.expiresAt - SKEW_MS <= Date.now()) {
      const next = await refresher(env.refreshToken);
      env = { accessToken: next.accessToken, refreshToken: next.refreshToken, expiresAt: Date.now() + next.expiresIn * 1000 };
      await db.update(schema.calendarAccounts)
        .set({ tokensEncrypted: encryptToken(JSON.stringify(env), encKey) })
        .where(eq(schema.calendarAccounts.id, acct.id));
    }

    const accessToken = env.accessToken;
    const provider = buildProvider(acct.provider, accessToken);
    return { provider, externalId: acct.externalId, accessToken };
  }

  /** The refresher for an account's provider kind, or undefined when none is configured. */
  function refresherFor(provider: string): TokenRefresher | undefined {
    if (provider === "google") {
      if (!googleConfig?.clientId) return undefined;
      const google = makeGoogleRefresher({ clientId: googleConfig.clientId, clientSecret: googleConfig.clientSecret });
      return async (refreshToken: string): Promise<TokenSet> => {
        const t = await google(refreshToken);
        return { idToken: "", accessToken: t.accessToken, refreshToken: t.refreshToken ?? refreshToken, expiresIn: t.expiresIn };
      };
    }
    // 'm365' (and any other graph-backed kind) uses the injected Microsoft refresher.
    return refresh;
  }

  /** Build the CalendarProvider for an account kind, closing over a fixed access token. */
  function buildProvider(provider: string, accessToken: string): CalendarProvider {
    if (provider === "google") {
      return new GoogleProvider({ getAccessToken: async () => accessToken });
    }
    if (provider === "m365") {
      const client = Client.init({ authProvider: (done) => done(null, accessToken) });
      return new GraphProvider(client);
    }
    // 'caldav' is handled in buildForAccount (it has no OAuth access token), so it
    // never reaches here. Don't silently route any other unknown kind to Graph.
    throw new Error(`unsupported calendar provider: ${provider}`);
  }

  const resolve = (async (hostId: string): Promise<ResolvedProvider> => {
    const accounts = await db.query.calendarAccounts.findMany({ where: eq(schema.calendarAccounts.userId, hostId) });
    const acct = pickPrimary(accounts);
    if (!acct) throw new Error(`no calendar account for host ${hostId}`);
    return buildForAccount(acct);
  }) as ProviderResolverWithRef;

  resolve.resolveForRef = async (ref: ExternalRef): Promise<ResolvedProvider> => {
    const accounts = await db.query.calendarAccounts.findMany({ where: eq(schema.calendarAccounts.userId, ref.hostId) });
    // Match the account the event was created on: same provider, and same
    // externalId (mailbox/calendar id) when more than one of that provider exists.
    const acct = accounts.find((a) => a.provider === ref.provider && a.externalId === ref.externalId)
      ?? accounts.find((a) => a.provider === ref.provider);
    if (!acct) throw new Error(`no ${ref.provider} calendar account for host ${ref.hostId}`);
    return buildForAccount(acct);
  };

  return resolve;
}
