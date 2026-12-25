import { type RequestHandler, Router } from "express";
import { rateLimit } from "../middleware/rateLimit.ts";
import { parseListingsQuery, type SearchFilters } from "../search/filters.ts";
import type { SearchService } from "../search/searchListings.ts";

/** A question costs one Gemini call, so questions are limited per signed-in user. */
export const QUESTIONS_PER_MINUTE = 20;

export interface ListingsRouteOptions {
  search: SearchService;
  /** Telegram login. Required only when the request carries a free-text question (`q`). */
  auth: RequestHandler;
}

/**
 * GET /listings
 *   Filters (all optional): category, budget_min, budget_max, condition, min_ram_gb, min_storage_gb,
 *   brand, include_unstated_specs, limit (max 50), offset.
 *   q: a free-text question that orders the results. Needs login (it costs an AI call).
 * Without `q` the route is public.
 */
export function createListingsRouter({ search, auth }: ListingsRouteOptions): Router {
  const router = Router();

  const validate: RequestHandler = (req, res, next) => {
    const parsed = parseListingsQuery(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        error: "invalid_query",
        issues: parsed.error.issues.map((issue) => {
          const field = issue.path.join(".");
          return { field: field === "query" ? "q" : field, message: issue.message };
        }),
      });
    }
    res.locals["filters"] = parsed.data;
    next();
  };

  // Runs `middleware` only for requests that carry a question.
  const onlyForQuestions =
    (middleware: RequestHandler): RequestHandler =>
    (req, res, next) =>
      (res.locals["filters"] as SearchFilters).query !== undefined ? middleware(req, res, next) : next();

  const limitQuestions = rateLimit({
    windowMs: 60_000,
    max: QUESTIONS_PER_MINUTE,
    key: (req) => (req.user ? `user:${req.user.id}` : undefined),
  });

  router.get(
    "/listings",
    validate,
    onlyForQuestions(auth),
    onlyForQuestions(limitQuestions),
    async (_req, res) => {
      const result = await search(res.locals["filters"] as SearchFilters);
      res.set("Cache-Control", "no-store");
      res.json(result);
    },
  );

  return router;
}
