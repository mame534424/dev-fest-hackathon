// The smallest database interface the search needs: parameterised SQL in, rows out.
// Production uses Prisma's raw queries (one connection pool for the whole app); tests use an
// in-memory Postgres with pgvector, so the real SQL is what gets tested.

export interface SqlClient {
  /** `text` uses $1, $2 ... placeholders. Values are always passed separately, never pasted into `text`. */
  query<T extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T[]>;
}

/** Works with a PrismaClient and with the client Prisma passes to `$transaction` callbacks. */
export interface PrismaRaw {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

export function createPrismaSql(prisma: PrismaRaw): SqlClient {
  return {
    query: <T extends object>(text: string, params: readonly unknown[] = []) =>
      prisma.$queryRawUnsafe<T[]>(text, ...params),
  };
}
