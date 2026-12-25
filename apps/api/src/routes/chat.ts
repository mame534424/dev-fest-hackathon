import { type RequestHandler, Router } from "express";
import { z } from "zod";
import { type ChatService, ConversationNotFoundError, MAX_MESSAGE_LENGTH } from "../chat/chatService.ts";
import { rateLimit } from "../middleware/rateLimit.ts";

/** One reply can take several Gemini calls; the free tier allows only a few per minute. */
export const CHAT_TURNS_PER_MINUTE = 5;

const bodySchema = z.object({
  conversationId: z.number().int().positive().optional(),
  message: z.string().trim().min(1, "must not be empty").max(MAX_MESSAGE_LENGTH),
});

/**
 * POST /chat  { conversationId?: number, message: string }
 *   -> { conversationId, messageId, reply, cards: ListingCard & { reason }[], suggestBrowse }
 * Needs the Telegram login. Without conversationId a new conversation is started.
 */
export function createChatRouter({ chat, auth }: { chat: ChatService; auth: RequestHandler }): Router {
  const router = Router();
  const limit = rateLimit({
    windowMs: 60_000,
    max: CHAT_TURNS_PER_MINUTE,
    key: (req) => (req.user ? `chat:${req.user.id}` : undefined),
  });

  router.post("/chat", auth, limit, async (req, res) => {
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: "invalid_body",
        issues: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
    }
    const user = req.user;
    if (!user) return res.status(401).json({ error: "unauthorized" });

    try {
      const reply = await chat({ userId: user.id, conversationId: parsed.data.conversationId, message: parsed.data.message });
      res.set("Cache-Control", "no-store");
      res.json(reply);
    } catch (err) {
      // Someone else's conversation looks exactly like one that does not exist.
      if (err instanceof ConversationNotFoundError) return res.status(404).json({ error: "conversation_not_found" });
      throw err;
    }
  });

  return router;
}
