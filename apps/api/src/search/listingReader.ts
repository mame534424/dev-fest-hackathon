import type { SqlClient } from "../db/sql.ts";
import { type ListingCard, type ListingRow, toListingCard } from "./listingCard.ts";
import { LISTING_FROM, LISTING_SELECT } from "./searchListings.ts";

// Loads listing cards by id with exactly the columns the search returns. The chat uses it to turn
// the model's picks into cards, so every fact on a card comes from the database.

export interface ReadOptions {
  /** Leave out sold and unavailable listings (for new replies). History may still show them. */
  availableOnly: boolean;
}

export interface ListingReader {
  /** Cards for the ids that exist (and pass the options), keyed by id. Unknown ids are left out. */
  getCards(ids: readonly number[], options: ReadOptions): Promise<Map<number, ListingCard & { availability: string }>>;
}

export function createListingReader(deps: { sql: SqlClient; excludeSeed?: boolean; now?: () => Date }): ListingReader {
  const now = deps.now ?? (() => new Date());
  return {
    async getCards(ids, { availableOnly }) {
      const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
      if (unique.length === 0) return new Map();
      const conditions = ["l.id = ANY($1::int[])"];
      if (availableOnly) conditions.push(`l.availability IN ('ACTIVE', 'UNKNOWN')`);
      if (deps.excludeSeed) conditions.push(`r.source <> 'seed'`);
      const rows = await deps.sql.query<ListingRow>(
        `SELECT ${LISTING_SELECT}, NULL::float8 AS similarity ${LISTING_FROM} WHERE ${conditions.join(" AND ")}`,
        [unique],
      );
      const at = now();
      return new Map(rows.map((row) => [row.id, { ...toListingCard(row, at), availability: row.availability }]));
    },
  };
}
