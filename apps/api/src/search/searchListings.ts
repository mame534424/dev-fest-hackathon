import { LLMError } from "../ai/errors.ts";
import type { SqlClient } from "../db/sql.ts";
import type { SearchFilters } from "./filters.ts";
import { type ListingCard, type ListingRow, parseDbTime, toListingCard } from "./listingCard.ts";
import { rankCandidates } from "./ranking.ts";

// One search for both the Browse screen and the chat. The rule it never breaks: filters are
// applied in SQL and are final. A question (`query`) only decides the ORDER of what passed.

/** With a question, this many best matches are ranked; more than a few hundred is never read. */
export const SEMANTIC_CANDIDATE_CAP = 300;
export const EMBEDDING_DIM = 768;

export interface SearchMeta {
  /** `semantic`: ordered by match to the question and freshness. `freshness`: newest posts first. */
  ranking: "semantic" | "freshness";
  /**
   * Set when a question was given but did not order the results:
   * not_configured (no embedding model or keys), unavailable (Gemini failed or is out of quota),
   * no_vectors (no matching listing has a vector yet).
   */
  rankingNote: "not_configured" | "unavailable" | "no_vectors" | null;
  /** With a condition filter: how many matching listings do not state a condition. They pass the filter. */
  conditionNotStated: number | null;
  /** Listings that pass every other filter but were left out because they do not state RAM or storage. */
  hiddenBySpecUnknown: number;
}

export interface SearchResult {
  listings: ListingCard[];
  /** Listings matching the filters, across all pages. */
  total: number;
  limit: number;
  offset: number;
  meta: SearchMeta;
}

export interface SearchDeps {
  sql: SqlClient;
  /** Only listings embedded with this model are compared to the question (GEMINI_EMBED_MODEL). */
  embedModel?: string | undefined;
  /** Turns the question into a vector with the same model and framing as the listings. */
  embedQuery?: ((text: string) => Promise<number[]>) | undefined;
  /** Leave out the fake listings of `npm run db:seed` (source "seed"). True in production. */
  excludeSeed?: boolean;
  now?: () => Date;
  logger?: Pick<Console, "warn">;
}

export type SearchService = (filters: SearchFilters) => Promise<SearchResult>;

export function createSearchService(deps: SearchDeps): SearchService {
  const now = deps.now ?? (() => new Date());
  const logger = deps.logger ?? console;
  const excludeSeed = deps.excludeSeed ?? false;

  return async function searchListings(filters) {
    const at = now();
    const asked = filters.query !== undefined;

    // 1. Turn the question into a vector. If that is impossible, fall back to newest-first.
    let vector: number[] | null = null;
    let note: SearchMeta["rankingNote"] = null;
    if (asked) {
      if (!deps.embedQuery || !deps.embedModel) {
        note = "not_configured";
      } else {
        try {
          const v = await deps.embedQuery(filters.query as string);
          if (v.length === EMBEDDING_DIM && v.every(Number.isFinite)) vector = v;
          else throw new Error(`expected ${EMBEDDING_DIM} numbers, got ${v.length}`);
        } catch (err) {
          // A provider problem (quota, timeout, bad key) must not break browsing. A bug must not hide.
          if (!(err instanceof LLMError) && !(err instanceof Error && err.message.startsWith("expected "))) throw err;
          logger.warn(`Search: could not embed the question (${err.name}: ${err.message}); ordering by newest.`);
          note = "unavailable";
        }
      }
    }

    // 2. The matching listings.
    const rows =
      vector && deps.embedModel
        ? await semanticRows(deps.sql, filters, vector, deps.embedModel, excludeSeed)
        : await newestRows(deps.sql, filters, excludeSeed);

    let listings: ListingCard[];
    let ranking: SearchMeta["ranking"] = "freshness";
    if (vector) {
      const ranked = rankCandidates(
        rows.items.map((r) => ({ row: r, id: r.id, similarity: r.similarity, postedAt: parseDbTime(r.posted_at) })),
        at,
      );
      // "semantic" means the question was used. An empty result still used it; only a set of
      // listings that all lack a usable vector falls back to newest-first.
      if (ranked.length === 0 || ranked.some((r) => r.similarity !== null)) ranking = "semantic";
      else note = "no_vectors";
      listings = ranked.slice(filters.offset, filters.offset + filters.limit).map((r) => toListingCard(r.row, at));
    } else {
      listings = rows.items.map((r) => toListingCard(r, at));
    }

    // 3. Counts that let the caller be honest about what the filters did.
    let total = rows.total;
    if (rows.items.length === 0 && filters.offset > 0) total = await countMatches(deps.sql, filters, excludeSeed);
    const hiddenBySpecUnknown = await countHiddenBySpecUnknown(deps.sql, filters, excludeSeed);

    return {
      listings,
      total,
      limit: filters.limit,
      offset: filters.offset,
      meta: {
        ranking,
        rankingNote: asked && ranking !== "semantic" ? (note ?? "unavailable") : null,
        conditionNotStated: filters.condition ? rows.unstatedCondition : null,
        hiddenBySpecUnknown,
      },
    };
  };
}

// --- SQL ------------------------------------------------------------------------------------

const TIME = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;
/** Columns of one listing card. Shared with the listing reader so both return the same facts. */
export const LISTING_SELECT = `
  l.id, l.price_etb, l.price_negotiable, l.condition::text AS condition, l.location, l.warranty,
  l.availability::text AS availability,
  to_char(l.posted_at, ${TIME}) AS posted_at,
  to_char(l.last_seen_at, ${TIME}) AS last_seen_at,
  l.seller_claims, p.category::text AS category, p.brand, p.model, p.specs,
  s.id AS store_id, s.display_name AS store_name, s.public_url AS store_url,
  r.url, r.source`;
export const LISTING_FROM = `
  FROM listings l
  JOIN products p ON p.id = l.product_id
  JOIN raw_posts r ON r.id = l.raw_post_id
  LEFT JOIN stores s ON s.id = l.store_id`;

/** Collects values and hands out typed placeholders, so no value is ever pasted into the SQL text. */
class Params {
  readonly values: unknown[] = [];
  add(value: unknown, cast: string): string {
    this.values.push(value);
    return `$${this.values.length}::${cast}`;
  }
}

// Spec keys are fixed here, never taken from the request, so they are safe inside the SQL text.
const SPEC_FILTERS = [
  { filter: "min_ram_gb", key: "ram_gb" },
  { filter: "min_storage_gb", key: "storage_gb" },
] as const;

/**
 * strict:  listings that do not state the spec are left out.
 * relaxed: they pass (only when the person asked for that).
 * hidden:  only the listings that strict leaves out because a spec is unknown (to count them).
 */
type SpecMode = "strict" | "relaxed" | "hidden";

function where(filters: SearchFilters, params: Params, specMode: SpecMode, excludeSeed: boolean): string {
  const c: string[] = [`l.availability IN ('ACTIVE', 'UNKNOWN')`];
  if (excludeSeed) c.push(`r.source <> 'seed'`);

  if (filters.category) c.push(`p.category = ${params.add(filters.category, `"Category"`)}`);

  // A listing without a price never matches a budget (CONTRACT.md).
  if (filters.budget_min !== undefined) c.push(`l.price_etb IS NOT NULL AND l.price_etb >= ${params.add(filters.budget_min, "int")}`);
  if (filters.budget_max !== undefined) c.push(`l.price_etb IS NOT NULL AND l.price_etb <= ${params.add(filters.budget_max, "int")}`);

  // UNKNOWN means the post did not say. It is not a mismatch (CONTRACT.md); the count is reported.
  if (filters.condition) {
    c.push(`(l.condition = 'UNKNOWN' OR l.condition = ANY(string_to_array(${params.add(filters.condition.join(","), "text")}, ',')::"Condition"[]))`);
  }

  if (filters.brand) c.push(`lower(p.brand) = lower(${params.add(filters.brand, "text")})`);

  const specs = SPEC_FILTERS.flatMap(({ filter, key }) => {
    const wanted = filters[filter];
    if (wanted === undefined) return [];
    // COALESCE: a product without the key gives NULL, and NOT NULL is NULL, which would silently drop the row.
    const known = `COALESCE(jsonb_typeof(p.specs -> '${key}') = 'number', false)`;
    // CASE keeps the numeric cast from running on a value that is not a number.
    const pass = `CASE WHEN ${known} THEN (p.specs ->> '${key}')::numeric >= ${params.add(wanted, "numeric")} ELSE false END`;
    return [{ known, pass }];
  });
  if (specs.length > 0) {
    if (specMode === "strict") c.push(...specs.map((s) => `(${s.pass})`));
    else {
      c.push(...specs.map((s) => `((${s.pass}) OR NOT (${s.known}))`));
      if (specMode === "hidden") c.push(`(${specs.map((s) => `NOT (${s.known})`).join(" OR ")})`);
    }
  }
  return c.join("\n    AND ");
}

interface Rows {
  items: ListingRow[];
  total: number;
  unstatedCondition: number;
}

type RowWithCounts = ListingRow & { total: number; unstated_condition: number | null };

const COUNTS = `
  count(*) OVER ()::int AS total,
  (count(*) FILTER (WHERE l.condition = 'UNKNOWN') OVER ())::int AS unstated_condition`;

async function newestRows(sql: SqlClient, filters: SearchFilters, excludeSeed: boolean): Promise<Rows> {
  const params = new Params();
  const conditions = where(filters, params, filters.include_unstated_specs ? "relaxed" : "strict", excludeSeed);
  const limit = params.add(filters.limit, "int");
  const offset = params.add(filters.offset, "int");
  const rows = await sql.query<RowWithCounts>(
    `SELECT ${LISTING_SELECT}, NULL::float8 AS similarity, ${COUNTS}
     ${LISTING_FROM}
     WHERE ${conditions}
     ORDER BY l.posted_at DESC NULLS LAST, l.id DESC
     LIMIT ${limit} OFFSET ${offset}`,
    params.values,
  );
  return summarise(rows);
}

async function semanticRows(sql: SqlClient, filters: SearchFilters, vector: number[], model: string, excludeSeed: boolean): Promise<Rows> {
  const params = new Params();
  const conditions = where(filters, params, filters.include_unstated_specs ? "relaxed" : "strict", excludeSeed);
  const q = params.add(`[${vector.join(",")}]`, "vector");
  const m = params.add(model, "text");
  const cap = params.add(SEMANTIC_CANDIDATE_CAP, "int");
  // Only vectors made by the same model can be compared. Others sort last but are still returned.
  const rows = await sql.query<RowWithCounts>(
    `SELECT ${LISTING_SELECT},
       CASE WHEN l.embedding IS NOT NULL AND l.embedding_model = ${m}
            THEN (1 - (l.embedding <=> ${q}))::float8 END AS similarity,
       ${COUNTS}
     ${LISTING_FROM}
     WHERE ${conditions}
     ORDER BY similarity DESC NULLS LAST, l.posted_at DESC NULLS LAST, l.id DESC
     LIMIT ${cap}`,
    params.values,
  );
  return summarise(rows);
}

function summarise(rows: RowWithCounts[]): Rows {
  const first = rows[0];
  return {
    items: rows.map(({ total: _t, unstated_condition: _u, ...row }) => row),
    total: first?.total ?? 0,
    unstatedCondition: first?.unstated_condition ?? 0,
  };
}

async function countMatches(sql: SqlClient, filters: SearchFilters, excludeSeed: boolean): Promise<number> {
  const params = new Params();
  const conditions = where(filters, params, filters.include_unstated_specs ? "relaxed" : "strict", excludeSeed);
  const rows = await sql.query<{ n: number }>(`SELECT count(*)::int AS n ${LISTING_FROM} WHERE ${conditions}`, params.values);
  return rows[0]?.n ?? 0;
}

async function countHiddenBySpecUnknown(sql: SqlClient, filters: SearchFilters, excludeSeed: boolean): Promise<number> {
  const specWanted = SPEC_FILTERS.some(({ filter }) => filters[filter] !== undefined);
  if (!specWanted || filters.include_unstated_specs) return 0;
  const params = new Params();
  const conditions = where(filters, params, "hidden", excludeSeed);
  const rows = await sql.query<{ n: number }>(`SELECT count(*)::int AS n ${LISTING_FROM} WHERE ${conditions}`, params.values);
  return rows[0]?.n ?? 0;
}
