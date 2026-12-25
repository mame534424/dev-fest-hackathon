import type { ListingCard } from "../search/listingCard.ts";
import type { ListingReader } from "../search/listingReader.ts";
import type { ChatStore, ConversationSummary } from "./chatStore.ts";

// Past conversations for the History screen. Only the owner can read them. Messages store card ids
// and reasons only; the facts are re-read from the database, so they are current. A listing that has
// since sold or gone is still shown, marked as no longer available, so the old reply makes sense.

/** Enough for any real conversation; protects the response size. */
export const MAX_HISTORY_MESSAGES = 200;

export interface HistoryCard extends ListingCard {
  reason: string;
  /** False when the listing has sold or is no longer offered. */
  available: boolean;
}

export interface HistoryConversation {
  id: number;
  createdAt: string;
  updatedAt: string;
  messages: {
    id: number;
    role: "user" | "assistant";
    text: string;
    cards: HistoryCard[];
    createdAt: string;
  }[];
}

export interface HistoryService {
  list(userId: number, options: { limit: number; offset: number }): Promise<{ conversations: ConversationSummary[]; total: number }>;
  /** Null when the conversation does not exist or belongs to someone else (the caller answers 404 for both). */
  get(userId: number, conversationId: number): Promise<HistoryConversation | null>;
}

export function createHistoryService(deps: { store: ChatStore; cards: ListingReader }): HistoryService {
  return {
    async list(userId, options) {
      const { items, total } = await deps.store.listConversations(userId, options);
      return { conversations: items, total };
    },

    async get(userId, conversationId) {
      const found = await deps.store.conversationMessages(conversationId, userId, MAX_HISTORY_MESSAGES);
      if (!found) return null;

      const ids = found.messages.flatMap((m) => m.cards.map((c) => c.listing_id));
      const cards = await deps.cards.getCards(ids, { availableOnly: false });

      return {
        id: conversationId,
        createdAt: found.createdAt,
        updatedAt: found.updatedAt,
        messages: found.messages.map((m) => ({
          id: m.id,
          role: m.role === "ASSISTANT" ? "assistant" : "user",
          text: m.content,
          createdAt: m.createdAt,
          cards: m.cards.flatMap((c) => {
            const card = cards.get(c.listing_id);
            if (!card) return []; // listings are never deleted; a missing one is left out rather than guessed
            const { availability, ...listing } = card;
            return [{ ...listing, reason: c.reason, available: availability === "ACTIVE" || availability === "UNKNOWN" }];
          }),
        })),
      };
    },
  };
}
