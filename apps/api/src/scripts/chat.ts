// Talk to the assistant from the terminal, with the real Gemini keys and the database in DATABASE_URL.
// Usage: npm run chat -- "I need a laptop for coding"
//        npm run chat -- "90k" --conversation 12          (continue a conversation; the id is printed each time)
//        npm run chat -- "hello" --user 123456 --json      (as another Telegram user id; raw JSON reply)
//        npm run chat -- "laptop under 60k" --api live      (through a DEPLOYED API: API_PUBLIC_URL, or --api https://...)
// Locally it writes the conversation to the database in DATABASE_URL, like the app does. With --api it
// goes through HTTP instead, signing a Telegram login with BOT_TOKEN, exactly as the Mini App does.
// Default user: Telegram id 1 (the dev user).
import { createHmac } from "node:crypto";
import { parseArgs } from "node:util";
import { createGeminiProvider } from "../ai/index.ts";
import { createChatService } from "../chat/chatService.ts";
import { createChatStore } from "../chat/chatStore.ts";
import { loadConfig } from "../config.ts";
import { createPrismaClient } from "../db/client.ts";
import { createPrismaDatabase, createPrismaSql } from "../db/sql.ts";
import { createPrismaUserStore } from "../db/userStore.ts";
import { createListingReader } from "../search/listingReader.ts";
import { createSearchService } from "../search/searchListings.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { conversation: { type: "string" }, user: { type: "string", default: "1" }, json: { type: "boolean" }, api: { type: "string" } },
});
const message = positionals.join(" ").trim();
if (!message) {
  console.error('Usage: npm run chat -- "your message" [--conversation <id>] [--user <telegram id>] [--json]');
  process.exit(1);
}

const config = loadConfig();

if (values.api) {
  await viaHttp(values.api === "live" ? config.API_PUBLIC_URL : values.api);
  process.exit(process.exitCode ?? 0);
}

const prisma = createPrismaClient(config.DATABASE_URL);
const llm = createGeminiProvider(config, "chat");
const excludeSeed = config.NODE_ENV === "production";

try {
  const user = await createPrismaUserStore(prisma).upsertByTelegramId({ telegramId: Number(values.user), language: null });
  const chat = createChatService({
    llm: config.GEMINI_CHAT_MODEL ? llm : undefined,
    search: createSearchService({
      sql: createPrismaSql(prisma),
      excludeSeed,
      embedModel: config.GEMINI_EMBED_MODEL,
      embedQuery: llm && config.GEMINI_EMBED_MODEL ? async (text) => (await llm.embed([text], { role: "query" }))[0] ?? [] : undefined,
    }),
    store: createChatStore(createPrismaDatabase(prisma)),
    cards: createListingReader({ sql: createPrismaSql(prisma), excludeSeed }),
  });

  const started = Date.now();
  const reply = await chat({
    userId: user.id,
    conversationId: values.conversation ? Number(values.conversation) : undefined,
    message,
  });

  print(reply, Date.now() - started);
} finally {
  await prisma.$disconnect();
}

type Reply = Awaited<ReturnType<ReturnType<typeof createChatService>>>;

function print(reply: Reply, ms: number) {
  if (values.json) {
    console.log(JSON.stringify(reply, null, 2));
  } else {
    console.log(`\nAssistant: ${reply.reply}`);
    for (const [i, card] of reply.cards.entries()) {
      const price = card.priceEtb === null ? "price not stated" : `${card.priceEtb.toLocaleString("en-US")} ETB`;
      console.log(`  ${i + 1}. #${card.id} ${card.title} | ${price} | ${card.freshness.label} | ${card.url}`);
      console.log(`     why: ${card.reason}`);
    }
    if (reply.suggestBrowse) console.log("  (the app would offer Browse here)");
    console.log(`\nconversation ${reply.conversationId} · ${ms} ms · continue with --conversation ${reply.conversationId}`);
  }
}

async function viaHttp(base: string | undefined) {
  if (!base) throw new Error("Set API_PUBLIC_URL or pass --api https://your-api");
  if (!config.BOT_TOKEN) throw new Error("BOT_TOKEN is needed to sign the Telegram login.");
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: Number(values.user), first_name: "Tester" }) };
  const check = Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(config.BOT_TOKEN).digest();
  const initData = new URLSearchParams({ ...fields, hash: createHmac("sha256", secret).update(check).digest("hex") }).toString();

  const started = Date.now();
  const res = await fetch(`${base.replace(/\/+$/, "")}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `tma ${initData}` },
    body: JSON.stringify({ message, ...(values.conversation ? { conversationId: Number(values.conversation) } : {}) }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    console.error(`HTTP ${res.status}: ${JSON.stringify(body)}`);
    process.exitCode = 1;
    return;
  }
  print(body as Reply, Date.now() - started);
}
