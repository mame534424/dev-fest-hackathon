import pg from "pg";

// The schema uses "timestamp without time zone" holding UTC, as Prisma does. pg would read those
// in the machine's own time zone (3 hours off in Addis Ababa), so read them as UTC here and
// always write dates with utc().
const TIMESTAMP_OID = 1114;

export type Db = pg.Pool;
export type Queryable = Pick<pg.PoolClient, "query">;

export function createDb(connectionString: string): Db {
  const types: pg.CustomTypesConfig = {
    getTypeParser: ((oid: number, format?: "text" | "binary") =>
      oid === TIMESTAMP_OID && format !== "binary"
        ? (value: string) => new Date(`${value.replace(" ", "T")}Z`)
        : pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser,
  };
  const pool = new pg.Pool({ connectionString, max: 3, types });
  // An idle connection dropped by the server must not crash a long-running process.
  pool.on("error", (err) => console.error(`database connection lost: ${err.message}`));
  return pool;
}

export function utc(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, -1) : null;
}

export async function inTransaction<T>(db: Db, work: (tx: Queryable) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    client.release();
    return result;
  } catch (err) {
    // A connection that can't even roll back is thrown away, not reused.
    const broken = await client.query("ROLLBACK").then(() => false, () => true);
    client.release(broken);
    throw err;
  }
}
