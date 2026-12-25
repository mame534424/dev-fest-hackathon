import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createDb, type Db } from "./db.ts";

// Database tests run only when TEST_DATABASE_URL points at a Postgres server with pgvector.
// Each test file gets its own throwaway database, so your data is never touched.
export const testDatabaseUrl = process.env.TEST_DATABASE_URL;

export async function createTestDb(): Promise<{ db: Db; url: string; drop: () => Promise<void> }> {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is not set");
  const name = `ingest_test_${randomBytes(6).toString("hex")}`;
  const admin = createDb(testDatabaseUrl);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(testDatabaseUrl);
  url.pathname = `/${name}`;
  const db = createDb(url.href);

  const migrations = new URL("../../api/prisma/migrations/", import.meta.url);
  for (const dir of readdirSync(migrations, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    await db.query(readFileSync(new URL(`${dir}/migration.sql`, migrations), "utf8"));
  }
  return {
    db,
    url: url.href,
    drop: async () => {
      await db.end();
      await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
    },
  };
}
