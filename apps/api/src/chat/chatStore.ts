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

export interface ConversationSummary {
  id: number;
  /** The first thing the user wrote, shortened. */
  title: string;
  /** The last message (user or assistant), shortened. */
  lastMessage: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface HistoryMessage {
  id: number;
  role: "USER" | "ASSISTANT";
  content: string;
  cards: StoredCard[];
  createdAt: string;
}

export interface ChatStore {
  findConversation(conversationId: number, userId: number): Promise<Conversation | null>;
  createConversation(userId: number): Promise<Conversation>;
  addUserMessage(conversationId: number, content: string): Promise<number>;
  /** The newest `limit` messages, oldest first. */
  recentMessages(conversationId: number, limit: number): Promise<StoredMessage[]>;
  /** Ids this conversation has already seen: shown as cards or returned by a search. */
  knownListingIds(conversationId: number): Promise<number[]>;
  /** This user's conversations that have at least one message, most recently used first. */
  listConversations(userId: number, options: { limit: number; offset: number }): Promise<{ items: ConversationSummary[]; total: number }>;
  /** Every message of one of this user's conversations, oldest first; null if it is not theirs. */
  conversationMessages(conversationId: number, userId: number, limit: number): Promise<{ createdAt: string; updatedAt: string; messages: HistoryMessage[] } | null>;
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
/** Stored UTC times (timestamp without time zone) as ISO text with Z. */
const ISO = (column: string) => `to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const TITLE_LENGTH = 80;
const shorten = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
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

    async listConversations(userId, { limit, offset }) {
      const rows = await db.query<{
        id: number;
        first_user: string | null;
        last_message: string | null;
        message_count: number;
        created_at: string;
        updated_at: string;
        total: number;
      }>(
        `SELECT c.id,
                (SELECT content FROM messages WHERE conversation_id = c.id AND role = 'USER' ORDER BY id ASC LIMIT 1) AS first_user,
                (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) AS last_message,
                (SELECT count(*)::int FROM messages WHERE conversation_id = c.id) AS message_count,
                ${ISO("c.created_at")} AS created_at,
                ${ISO("c.updated_at")} AS updated_at,
                count(*) OVER ()::int AS total
           FROM conversations c
          WHERE c.user_id = $1 AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)
          ORDER BY c.updated_at DESC, c.id DESC
          LIMIT $2 OFFSET $3`,
        [userId, limit, offset],
      );
      let total = rows[0]?.total ?? 0;
      if (rows.length === 0 && offset > 0) {
        const count = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM conversations c WHERE c.user_id = $1 AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)`,
          [userId],
        );
        total = count[0]?.n ?? 0;
      }
      return {
        total,
        items: rows.map((r) => ({
          id: r.id,
          title: shorten(r.first_user ?? r.last_message ?? "", TITLE_LENGTH),
          lastMessage: shorten(r.last_message ?? "", 120),
          messageCount: r.message_count,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      };
    },

    async conversationMessages(conversationId, userId, limit) {
      const owner = await db.query<{ created_at: string; updated_at: string }>(
        `SELECT ${ISO("created_at")} AS created_at, ${ISO("updated_at")} AS updated_at FROM conversations WHERE id = $1 AND user_id = $2`,
        [conversationId, userId],
      );
      const conversation = owner[0];
      if (!conversation) return null;
      const rows = await db.query<{ id: number; role: string; content: string; cards: unknown; created_at: string }>(
        `SELECT id, role::text AS role, content, cards, created_at FROM (
           SELECT id, role, content, cards, ${ISO("created_at")} AS created_at FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
         ) recent ORDER BY id ASC`,
        [conversationId, limit],
      );
      return {
        createdAt: conversation.created_at,
        updatedAt: conversation.updated_at,
        messages: rows.map((r) => ({
          id: r.id,
          role: r.role === "ASSISTANT" ? "ASSISTANT" : "USER",
          content: r.content,
          cards: asCards(r.cards) ?? [],
          createdAt: r.created_at,
        })),
      };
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
