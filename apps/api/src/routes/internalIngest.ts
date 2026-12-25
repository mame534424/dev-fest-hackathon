import { createHash, timingSafeEqual } from "node:crypto";
import { type RequestHandler, Router } from "express";
import type { IngestRunner } from "../ingest/ingestRunner.ts";

/** Compares hashes, so the time taken says nothing about the secret, also when the lengths differ. */
export function sameSecret(given: string, secret: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

/**
 * POST /internal/ingest         -> 202 { status: "started", run }, or 409 { error: "already_running", run }
 * GET  /internal/ingest/status  -> 200 { run }
 * Both need the X-Ingest-Secret header (INGEST_SECRET). Called by the scheduler (cron-job.org), not by users.
 */
export function createInternalIngestRouter({ ingest, secret }: { ingest: IngestRunner; secret: string }): Router {
  const router = Router();
  const requireSecret: RequestHandler = (req, res, next) => {
    const given = req.get("x-ingest-secret");
    if (!given || !sameSecret(given, secret)) return res.status(401).json({ error: "unauthorized" });
    res.set("Cache-Control", "no-store");
    next();
  };

  router.post("/internal/ingest", requireSecret, (_req, res) => {
    const { started, status } = ingest.start();
    if (!started) return res.status(409).json({ error: "already_running", run: status });
    res.status(202).json({ status: "started", run: status });
  });

  router.get("/internal/ingest/status", requireSecret, (_req, res) => {
    res.json({ run: ingest.status() });
  });

  return router;
}
