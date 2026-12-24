import type { PrismaClient } from "./client.ts";

export interface StoredUser {
  id: number;
  telegramId: number;
  language: string | null;
}

// What the auth middleware needs from the database. A fake implements it in tests.
export interface UserStore {
  /** Creates the user on first visit; updates the language when Telegram sends one. */
  upsertByTelegramId(input: { telegramId: number; language: string | null }): Promise<StoredUser>;
}

export function createPrismaUserStore(prisma: PrismaClient): UserStore {
  return {
    async upsertByTelegramId({ telegramId, language }) {
      const row = await prisma.user.upsert({
        where: { telegramId: BigInt(telegramId) },
        create: { telegramId: BigInt(telegramId), language },
        // Keep the stored language when this request carries none.
        update: language ? { language } : {},
      });
      return { id: row.id, telegramId: Number(row.telegramId), language: row.language };
    },
  };
}
