// Shared by tests only. Not imported by app code (excluded from the production build).
import { createHmac } from "node:crypto";
import type { AppDeps } from "./app.ts";
import type { StoredUser, UserStore } from "./db/userStore.ts";
import type { ChatService } from "./chat/chatService.ts";
import type { HistoryService } from "./chat/historyService.ts";
import type { SearchResult, SearchService } from "./search/searchListings.ts";

export const TEST_BOT_TOKEN = "123456789:TEST_token_for_unit_tests_only_0123456789";

/** Builds initData signed the way Telegram does (see verifyInitData.ts). */
export function signInitData(
  fields: Record<string, string>,
  botToken: string = TEST_BOT_TOKEN,
): string {
  const dataCheckString = Object.entries(fields)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(dataCheckString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

export interface TestUserOptions {
  id?: number;
  firstName?: string;
  languageCode?: string;
  authDate?: number; // seconds
}

export function validInitData(options: TestUserOptions = {}, botToken = TEST_BOT_TOKEN): string {
  const { id = 42, firstName = "Abebe", languageCode = "am", authDate = Math.floor(Date.now() / 1000) } = options;
  return signInitData(
    {
      auth_date: String(authDate),
      query_id: "AAHdF6IQAAAAAN0XohDhrOrc",
      user: JSON.stringify({ id, first_name: firstName, language_code: languageCode }),
    },
    botToken,
  );
}

/** In-memory UserStore. */
export function fakeUserStore(): UserStore & { users: StoredUser[] } {
  const users: StoredUser[] = [];
  return {
    users,
    async upsertByTelegramId({ telegramId, language }) {
      let user = users.find((u) => u.telegramId === telegramId);
      if (!user) {
        user = { id: users.length + 1, telegramId, language };
        users.push(user);
      } else if (language) {
        user.language = language;
      }
      return { ...user };
    },
  };
}

/** A search that returns nothing; tests of other routes do not care about listings. */
export const emptySearch: SearchService = async (filters) => ({
  listings: [],
  total: 0,
  limit: filters.limit,
  offset: filters.offset,
  meta: { ranking: "freshness", rankingNote: null, conditionNotStated: null, hiddenBySpecUnknown: 0 },
} satisfies SearchResult);

/** A chat that must not be reached; tests of other routes do not use it. */
export const unusedChat: ChatService = async () => {
  throw new Error("chat was not expected in this test");
};

/** A history that must not be reached; tests of other routes do not use it. */
export const unusedHistory: HistoryService = {
  list: async () => {
    throw new Error("history was not expected in this test");
  },
  get: async () => {
    throw new Error("history was not expected in this test");
  },
};

export function testDeps(
  overrides: Partial<AppDeps["config"]> = {},
  userStore: UserStore = fakeUserStore(),
  search: SearchService = emptySearch,
  chat: ChatService = unusedChat,
  history: HistoryService = unusedHistory,
): AppDeps {
  return {
    config: {
      NODE_ENV: "test",
      BOT_TOKEN: TEST_BOT_TOKEN,
      DEV_AUTH_BYPASS: false,
      INIT_DATA_MAX_AGE_SEC: 86_400,
      WEB_ORIGINS: ["http://localhost:3000"],
      ...overrides,
    },
    userStore,
    search,
    chat,
    history,
  };
}
