import { describe, it, expect } from "vitest";
import { and, eq, isNull, or } from "drizzle-orm";
import * as schema from "@cadence/db";
import { findFakeUserForUpdate } from "./helpers/fake-user-where.js";

const FIELDS = {
  id: "id" as const,
  entra_oid: "entraOid" as const,
  google_sub: "googleSub" as const,
  cloudflare_sub: "cloudflareSub" as const,
};

type Row = {
  id: string;
  entraOid: string | null;
  googleSub: string | null;
  cloudflareSub: string | null;
};

describe("findFakeUserForUpdate", () => {
  it("matches a null provider subject on a conditional link write", () => {
    const users: Row[] = [{ id: "user-1", entraOid: null, googleSub: null, cloudflareSub: null }];
    const where = and(
      eq(schema.users.id, "user-1"),
      or(isNull(schema.users.googleSub), eq(schema.users.googleSub, "g-new")),
    );
    expect(findFakeUserForUpdate(users, FIELDS, where)?.id).toBe("user-1");
  });

  it("does not match a conflicting provider subject", () => {
    const users: Row[] = [{ id: "user-1", entraOid: null, googleSub: "g-other", cloudflareSub: null }];
    const where = and(
      eq(schema.users.id, "user-1"),
      or(isNull(schema.users.googleSub), eq(schema.users.googleSub, "g-new")),
    );
    expect(findFakeUserForUpdate(users, FIELDS, where)).toBeUndefined();
  });
});
