import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import postgres from "postgres";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "../../../../packages/db/drizzle");

export interface TestDb {
  url: string;
  sql: ReturnType<typeof postgres>;
  container: StartedPostgreSqlContainer;
  stop: () => Promise<void>;
}

export async function startTestDb(): Promise<TestDb> {
  const container = await new PostgreSqlContainer("postgres:16-alpine").start();
  const url = container.getConnectionUri();
  const sql = postgres(url, { max: 5 });
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) {
    const ddl = readFileSync(join(migrationsDir, f), "utf8");
    await sql.unsafe(ddl);
  }
  return {
    url,
    sql,
    container,
    stop: async () => {
      await sql.end({ timeout: 5 });
      await container.stop();
    },
  };
}
