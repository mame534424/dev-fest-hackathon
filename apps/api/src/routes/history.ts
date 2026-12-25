import { type RequestHandler, Router } from "express";
import { z } from "zod";
import type { HistoryService } from "../chat/historyService.ts";
import { rateLimit } from "../middleware/rateLimit.ts";

/** Reading history costs no AI call; the limit only stops runaway clients. */
export const HISTORY_REQUESTS_PER_MINUTE = 60;

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
const idParam = z.coerce.number().int().positive().max(2_147_483_647);

/**
 * GET /history                -> { conversations: [{ id, title, lastMessage, messageCount, createdAt, updatedAt }], total, limit, offset }
 * GET /history/:conversationId -> { id, createdAt, updatedAt, messages: [{ id, role, text, cards, createdAt }] }
 * Both need the Telegram login and only ever show the caller's own conversations.
 */
export function createHistoryRouter({ history, auth }: { history: HistoryService; auth: RequestHandler }): Router {
  const router = Router();
  const limit = rateLimit({ windowMs: 60_000, max: HISTORY_REQUESTS_PER_MINUTE, key: (req) => (req.user ? `history:${req.user.id}` : undefined) });

  router.get("/history", auth, limit, async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: "invalid_query", issues: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) });
    }
    if (!req.user) return res.status(401).json({ error: "unauthorized" });
    const result = await history.list(req.user.id, parsed.data);
    res.set("Cache-Control", "no-store");
    res.json({ ...result, limit: parsed.data.limit, offset: parsed.data.offset });
  });

  router.get("/history/:conversationId", auth, limit, async (req, res) => {
    const id = idParam.safeParse(req.params["conversationId"]);
    if (!id.success) return res.status(400).json({ error: "invalid_conversation_id" });
    if (!req.user) return res.status(401).json({ error: "unauthorized" });
    const conversation = await history.get(req.user.id, id.data);
    // Someone else's conversation looks exactly like one that does not exist.
    if (!conversation) return res.status(404).json({ error: "conversation_not_found" });
    res.set("Cache-Control", "no-store");
    res.json(conversation);
  });

  return router;
}
