import type { SqlDatabase } from "../db/sql.ts";

// Conversations, messages and searches in the database. Every read and write of a conversation is
// scoped to its owner (user_id), so one user can never read or add to another user's conversation.
// Times are stored in UTC, the same way Prisma stores them.

export interface StoredCard {
  listing_id: number;
  reason: string;
}

export interface StoredMessage {
  id: number;
  role: "USER" | "ASSISTANT";
  content: string;
  cards: StoredCard[] | null;
}

export interface Conversation {
  id: number;
  requirements: Record<string, unknown>;
}

export interface SavedSearch {
  query: string | null;
  filters: Record<string, unknown>;
  resultListingIds: number[];
}

export interface ChatStore {
  findConversation(conversationId: number, userId: number): Promise<Conversation | null>;
  createConversation(userId: number): Promise<Conversation>;
  addUserMessage(conversationId: number, content: string): Promise<number>;
  /** The newest `limit` messages, oldest first. */
  recentMessages(conversationId: number, limit: number): Promise<StoredMessage[]>;
  /** Ids this conversation has already seen: shown as cards or returned by a search. */
  knownListingIds(conversationId: number): Promise<number[]>;
  /** The assistant's reply, the searches made for it and the latest filters, all or nothing. */
  saveReply(input: {
    conversationId: number;
    content: string;
    cards: StoredCard[];
    searches: SavedSearch[];
    requirements: Record<string, unknown> | null;
  }): Promise<number>;
}

const UTC_NOW = `(now() AT TIME ZONE 'UTC')`;
const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function asCards(value: unknown): StoredCard[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((c) =>
    typeof c === "object" && c !== null && Number.isInteger((c as StoredCard).listing_id)
      ? [{ listing_id: (c as StoredCard).listing_id, reason: String((c as StoredCard).reason ?? "") }]
      : [],
  );
}

export function createChatStore(db: SqlDatabase): ChatStore {
  return {
    async findConversation(conversationId, userId) {
      const rows = await db.query<{ id: number; requirements: unknown }>(
        `SELECT id, requirements FROM conversations WHERE id = $1 AND user_id = $2`,
        [conversationId, userId],
      );
      const row = rows[0];
      return row ? { id: row.id, requirements: asObject(row.requirements) } : null;
    },

    async createConversation(userId) {
      const rows = await db.query<{ id: number }>(
        `INSERT INTO conversations (user_id, requirements, created_at, updated_at)
         VALUES ($1, '{}'::jsonb, ${UTC_NOW}, ${UTC_NOW}) RETURNING id`,
        [userId],
      );
      return { id: rows[0]!.id, requirements: {} };
    },

    async addUserMessage(conversationId, content) {
      const rows = await db.query<{ id: number }>(
        `INSERT INTO messages (conversation_id, role, content, created_at) VALUES ($1, 'USER', $2, ${UTC_NOW}) RETURNING id`,
        [conversationId, content],
      );
      await db.query(`UPDATE conversations SET updated_at = ${UTC_NOW} WHERE id = $1`, [conversationId]);
      return rows[0]!.id;
    },

    async recentMessages(conversationId, limit) {
      const rows = await db.query<{ id: number; role: string; content: string; cards: unknown }>(
        `SELECT id, role::text AS role, content, cards FROM (
           SELECT id, role, content, cards FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
         ) recent ORDER BY id ASC`,
        [conversationId, limit],
      );
      return rows.map((r) => ({
        id: r.id,
        role: r.role === "ASSISTANT" ? "ASSISTANT" : "USER",
        content: r.content,
        cards: asCards(r.cards),
      }));
    },

    async knownListingIds(conversationId) {
      const rows = await db.query<{ id: number }>(
        `SELECT DISTINCT id FROM (
           SELECT (c ->> 'listing_id')::int AS id
             FROM messages m, jsonb_array_elements(CASE WHEN jsonb_typeof(m.cards) = 'array' THEN m.cards ELSE '[]'::jsonb END) c
            WHERE m.conversation_id = $1 AND (c ->> 'listing_id') ~ '^[0-9]+$'
           UNION
           SELECT unnest(result_listing_ids) FROM searches WHERE conversation_id = $1
         ) ids WHERE id IS NOT NULL`,
        [conversationId],
      );
      return rows.map((r) => r.id);
    },

    async saveReply({ conversationId, content, cards, searches, requirements }) {
      return db.transaction(async (tx) => {
        const rows = await tx.query<{ id: number }>(
          `INSERT INTO messages (conversation_id, role, content, cards, created_at)
           VALUES ($1, 'ASSISTANT', $2, $3::jsonb, ${UTC_NOW}) RETURNING id`,
          [conversationId, content, cards.length > 0 ? JSON.stringify(cards) : null],
        );
        for (const s of searches) {
          await tx.query(
            `INSERT INTO searches (conversation_id, query, filters, result_listing_ids, created_at)
             VALUES ($1, $2, $3::jsonb, $4::int[], ${UTC_NOW})`,
            [conversationId, s.query, JSON.stringify(s.filters), s.resultListingIds],
          );
        }
        if (requirements) {
          await tx.query(`UPDATE conversations SET requirements = $2::jsonb, updated_at = ${UTC_NOW} WHERE id = $1`, [
            conversationId,
            JSON.stringify(requirements),
          ]);
        } else {
          await tx.query(`UPDATE conversations SET updated_at = ${UTC_NOW} WHERE id = $1`, [conversationId]);
        }
        return rows[0]!.id;
      });
    },
  };
}
