import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, inTransaction } from "./db.ts";
import { createTestDb, testDatabaseUrl } from "./testDb.ts";

const recorder = () => {
  const waits: number[] = [];
  return { waits, retry: { attempts: 4, firstWaitMs: 100, maxWaitMs: 300, sleep: async (ms: number) => void waits.push(ms), log: () => {} } };
};

it("tries an unreachable database a few times, then fails", async () => {
  const { waits, retry } = recorder();
  const db = createDb("postgresql://nobody@127.0.0.1:1/none", retry);
  await expect(db.query("SELECT 1")).rejects.toMatchObject({ code: "ECONNREFUSED" });
  expect(waits).toEqual([100, 200, 300]);
  await db.end();
});

describe.skipIf(!testDatabaseUrl)("a lost connection, with a real database", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let url: string;
  beforeAll(async () => ({ db, drop, url } = await createTestDb()));
  afterAll(() => drop());

  it("runs the whole transaction again, once, without ending the process", async () => {
    const { waits, retry } = recorder();
    const flaky = createDb(url, retry);
    await db.query("CREATE TABLE notes (text text)");
    let runs = 0;
    const result = await inTransaction(flaky, async (tx) => {
      runs += 1;
      await tx.query("INSERT INTO notes VALUES ('saved')");
      if (runs === 1) {
        const { rows } = await tx.query("SELECT pg_backend_pid() AS pid");
        await db.query("SELECT pg_terminate_backend($1)", [rows[0].pid]);
        await tx.query("SELECT 1");
      }
      return "done";
    });
    expect(result).toBe("done");
    expect(waits).toEqual([100]);
    expect((await db.query("SELECT text FROM notes")).rows).toEqual([{ text: "saved" }]);
    await flaky.end();
  });

  it("does not repeat a statement the database refused", async () => {
    const { waits, retry } = recorder();
    const other = createDb(url, retry);
    await expect(other.query("SELECT * FROM missing_table")).rejects.toThrow("missing_table");
    expect(waits).toEqual([]);
    await other.end();
  });
});
