import pg from "pg";
import { growingWait, realSleep, seconds, type Sleep } from "./retry.ts";

// The schema uses "timestamp without time zone" holding UTC, as Prisma does. pg would read those
// in the machine's own time zone (3 hours off in Addis Ababa), so read them as UTC here and
// always write dates with utc().
const TIMESTAMP_OID = 1114;

export interface DbRetry {
  /** Tries in total, the first one included. */
  attempts: number;
  firstWaitMs: number;
  maxWaitMs: number;
  sleep?: Sleep;
  log?: (message: string) => void;
}

/** A pool whose query() tries again after a lost connection. Every statement we run is safe to repeat. */
export type Db = pg.Pool & { withRetry<T>(work: () => Promise<T>): Promise<T> };
export type Queryable = Pick<pg.PoolClient, "query">;

const CONNECTION_CODES = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH",
  "57P01", "57P02", "57P03", // server is stopping or starting
  "53300", // too many connections
]);

/** True when the database can't be reached, as opposed to refusing one statement. */
export function isConnectionError(err: unknown): boolean {
  const { code, message } = err as { code?: string; message?: string };
  return (
    (code !== undefined && (CONNECTION_CODES.has(code) || code.startsWith("08"))) ||
    /connection terminated|not queryable|timeout exceeded when trying to connect/i.test(message ?? "")
  );
}

export function createDb(connectionString: string, retry: DbRetry = { attempts: 1, firstWaitMs: 0, maxWaitMs: 0 }): Db {
  const types: pg.CustomTypesConfig = {
    getTypeParser: ((oid: number, format?: "text" | "binary") =>
      oid === TIMESTAMP_OID && format !== "binary"
        ? (value: string) => new Date(`${value.replace(" ", "T")}Z`)
        : pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser,
  };
  const { attempts, firstWaitMs, maxWaitMs, sleep = realSleep, log = console.error } = retry;
  const pool = new pg.Pool({ connectionString, max: 3, types });
  // An idle connection dropped by the server must not crash a long-running process.
  pool.on("error", (err) => log(`database connection lost: ${err.message}`));

  async function withRetry<T>(work: () => Promise<T>): Promise<T> {
    for (let failures = 1; ; failures += 1) {
      try {
        return await work();
      } catch (err) {
        if (!isConnectionError(err) || failures >= attempts) throw err;
        const wait = growingWait(failures, firstWaitMs, maxWaitMs);
        log(`database: ${(err as Error).message}; trying again in ${seconds(wait)}`);
        await sleep(wait);
      }
    }
  }
  const query = pool.query.bind(pool) as (text: string, values?: unknown[]) => Promise<pg.QueryResult>;
  return Object.assign(pool, {
    withRetry,
    query: ((text: string, values?: unknown[]) => withRetry(() => query(text, values))) as typeof pool.query,
  });
}

export function utc(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, -1) : null;
}

/** Runs `work` in a transaction. After a lost connection the whole transaction runs again. */
export async function inTransaction<T>(db: Db, work: (tx: Queryable) => Promise<T>): Promise<T> {
  return db.withRetry(async () => {
    const client = await db.connect();
    // Without a listener, a connection lost during the transaction would end the process.
    const ignore = () => {};
    client.on("error", ignore);
    let broken = false;
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      // A connection that can't even roll back is thrown away, not reused.
      broken = await client.query("ROLLBACK").then(() => false, () => true);
      throw err;
    } finally {
      if (!broken) client.off("error", ignore);
      client.release(broken);
    }
  });
}
