import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import postgres from "postgres";
import { runMigrations } from "../../../scripts/migrate.ts";

let container: StartedPostgreSqlContainer;
let url: string;

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:16-alpine").start();
  url = container.getConnectionUri();
}, 120_000);

afterAll(async () => {
  await container?.stop();
});

describe("migrate script", () => {
  it("applies all migrations and is idempotent on re-run", async () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.join(" "));
      origLog(...args);
    };
    try {
      await runMigrations(url);
      const firstRun = [...logs];
      logs.length = 0;
      await runMigrations(url);
      const secondRun = [...logs];

      expect(firstRun.some((l) => l.includes("apply  0000"))).toBe(true);
      expect(secondRun.some((l) => l.includes("skip   0000"))).toBe(true);
    } finally {
      console.log = origLog;
    }
  });

  it("created the expected tables", async () => {
    const sql = postgres(url, { max: 1 });
    const rows = await sql<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`;
    const names = rows.map((r) => r.table_name);
    await sql.end();
    expect(names).toContain("bookings");
    expect(names).toContain("booking_hosts");
    expect(names).toContain("_migrations");
  });
});
