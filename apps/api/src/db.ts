import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@cadence/db";
import type { CalendarProvider } from "@cadence/shared";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/** Resolves a hostId to a provider + credentials for calendar API calls. */
export type ProviderResolver = (hostId: string) => Promise<{
  provider: CalendarProvider;
  externalId: string;
  accessToken: string;
}>;

export function makeDb(url: string): { db: Db; sql: ReturnType<typeof postgres> } {
  const sql = postgres(url, { max: 10 });
  return { db: drizzle(sql, { schema }), sql };
}
