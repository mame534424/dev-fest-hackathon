import type { RequestHandler } from "express";

// A small fixed-window limiter, kept in memory. Enough for one API instance (Render free tier).
// It protects routes that cost an AI call per request, so one user cannot use up the free quota.

export interface RateLimitOptions {
  windowMs: number;
  /** Requests allowed per key in each window. */
  max: number;
  /** Who is counted. Return undefined to skip limiting. */
  key: (req: Parameters<RequestHandler>[0]) => string | undefined;
  now?: () => number;
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const { windowMs, max, key } = options;
  const now = options.now ?? Date.now;
  const windows = new Map<string, { resetAt: number; count: number }>();

  return (req, res, next) => {
    const id = key(req);
    if (id === undefined) return next();

    const t = now();
    // Forget finished windows now and then so the map cannot grow without bound.
    if (windows.size > 5000) for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);

    let w = windows.get(id);
    if (!w || w.resetAt <= t) {
      w = { resetAt: t + windowMs, count: 0 };
      windows.set(id, w);
    }
    w.count += 1;

    if (w.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((w.resetAt - t) / 1000));
      res.set("Retry-After", String(retryAfterSec));
      return res.status(429).json({ error: "rate_limited", retryAfterSec });
    }
    next();
  };
}
