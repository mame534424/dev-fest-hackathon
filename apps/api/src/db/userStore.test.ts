import { describe, expect, it } from "vitest";
import type { PrismaClient } from "./client.ts";
import { createPrismaUserStore } from "./userStore.ts";

interface UpsertArgs {
  where: { telegramId: bigint };
  create: { telegramId: bigint; language: string | null };
  update: { language?: string };
}

// Records the arguments of prisma.user.upsert and returns a row like the database would.
function fakePrisma(row = { id: 7, telegramId: 9_007_199_254n, language: "am" as string | null }) {
  const calls: UpsertArgs[] = [];
  const prisma = {
    user: {
      upsert: async (args: UpsertArgs) => {
        calls.push(args);
        return row;
      },
    },
  } as unknown as PrismaClient;
  return { prisma, calls };
}

describe("createPrismaUserStore", () => {
  it("looks the user up by telegram id as a BigInt and maps the row back to numbers", async () => {
    const { prisma, calls } = fakePrisma();
    const user = await createPrismaUserStore(prisma).upsertByTelegramId({ telegramId: 9_007_199_254, language: "am" });

    expect(calls[0]?.where).toEqual({ telegramId: 9_007_199_254n });
    expect(calls[0]?.create).toEqual({ telegramId: 9_007_199_254n, language: "am" });
    expect(user).toEqual({ id: 7, telegramId: 9_007_199_254, language: "am" });
  });

  it("updates the stored language only when Telegram sends one", async () => {
    const { prisma, calls } = fakePrisma();
    const store = createPrismaUserStore(prisma);

    await store.upsertByTelegramId({ telegramId: 5, language: "en" });
    await store.upsertByTelegramId({ telegramId: 5, language: null });

    expect(calls[0]?.update).toEqual({ language: "en" });
    expect(calls[1]?.update).toEqual({}); // an existing language is never erased
  });
});
