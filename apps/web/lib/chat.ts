import { apiFetch } from "./api";
import type { ListingCard } from "./listings";

// POST /chat (see apps/api/src/routes/chat.ts). The reply text is the assistant's; every fact on a
// card comes from the database.

export interface ChatCard extends ListingCard {
  /** Why the assistant picked it. Written by AI. */
  reason: string;
}

export interface ChatReply {
  conversationId: number;
  messageId: number;
  reply: string;
  cards: ChatCard[];
  /** The assistant could not answer (AI busy or out of quota): offer Browse. */
  suggestBrowse: boolean;
}

export type ChatErrorKind = "login" | "expired" | "rate_limited" | "not_found" | "invalid" | "server" | "network";

export class ChatError extends Error {
  constructor(
    readonly kind: ChatErrorKind,
    readonly retryAfterSec?: number,
  ) {
    super(kind);
  }
}

export const MAX_MESSAGE_LENGTH = 1000;

export async function sendChat(input: { message: string; conversationId?: number | null }, signal?: AbortSignal): Promise<ChatReply> {
  let res: Response;
  try {
    res = await apiFetch("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: input.message, ...(input.conversationId ? { conversationId: input.conversationId } : {}) }),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ChatError("network");
  }
  if (res.ok) return (await res.json()) as ChatReply;

  const body = (await res.json().catch(() => ({}))) as { reason?: string; retryAfterSec?: number };
  if (res.status === 401) throw new ChatError(body.reason === "expired" ? "expired" : "login");
  if (res.status === 429) throw new ChatError("rate_limited", body.retryAfterSec ?? Number(res.headers.get("retry-after") ?? 30));
  if (res.status === 404) throw new ChatError("not_found");
  if (res.status === 400) throw new ChatError("invalid");
  throw new ChatError("server");
}
