import cors from "cors";
import express, { type Express, type RequestHandler } from "express";
import type { ChatService } from "./chat/chatService.ts";
import type { HistoryService } from "./chat/historyService.ts";
import type { Config } from "./config.ts";
import type { UserStore } from "./db/userStore.ts";
import { requireTelegramUser } from "./middleware/requireTelegramUser.ts";
import { healthRouter } from "./routes/health.ts";
import { createChatRouter } from "./routes/chat.ts";
import { createHistoryRouter } from "./routes/history.ts";
import { createListingsRouter } from "./routes/listings.ts";
import { createMeRouter } from "./routes/me.ts";
import { createInternalIngestRouter } from "./routes/internalIngest.ts";
import type { IngestRunner } from "./ingest/ingestRunner.ts";
import type { SearchService } from "./search/searchListings.ts";

export interface AppDeps {
  config: Pick<
    Config,
    "BOT_TOKEN" | "DEV_AUTH_BYPASS" | "INIT_DATA_MAX_AGE_SEC" | "WEB_ORIGINS" | "NODE_ENV"
  >;
  userStore: UserStore;
  /** Runs the listing search behind GET /listings. */
  search: SearchService;
  /** Answers POST /chat. */
  chat: ChatService;
  /** Answers GET /history and GET /history/:id. */
  history: HistoryService;
  /** Handles POST /telegram/webhook. Only set when BOT_MODE=webhook. */
  telegramWebhook?: RequestHandler;
  /** Runs ingestion for POST /internal/ingest. The routes exist only with this and INGEST_SECRET. */
  ingest?: { runner: IngestRunner; secret: string };
}

// Builds the Express app without starting a server or touching the database,
// so tests can use it directly with supertest.
export function createApp(deps: AppDeps): Express {
  const { config, userStore, search, chat, history, telegramWebhook, ingest } = deps;
  const app = express();
  app.disable("x-powered-by");

  app.use(
    cors({
      origin: config.WEB_ORIGINS,
      methods: ["GET", "POST"],
      allowedHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  const auth = requireTelegramUser({
    botToken: config.BOT_TOKEN,
    maxAgeSec: config.INIT_DATA_MAX_AGE_SEC,
    userStore,
    devBypass: config.DEV_AUTH_BYPASS,
  });

  app.use(healthRouter);
  app.use(createMeRouter(auth));
  app.use(createListingsRouter({ search, auth }));
  app.use(createChatRouter({ chat, auth }));
  app.use(createHistoryRouter({ history, auth }));
  if (telegramWebhook) app.post("/telegram/webhook", telegramWebhook);
  if (ingest) app.use(createInternalIngestRouter({ ingest: ingest.runner, secret: ingest.secret }));

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  // Last: never leak internals. Log the message only, because errors can carry user input.
  app.use(((err, _req, res, _next) => {
    if ((err as { type?: string }).type === "entity.parse.failed") return res.status(400).json({ error: "invalid_json" });
    if ((err as { type?: string }).type === "entity.too.large") return res.status(413).json({ error: "too_large" });
    console.error("Unhandled error:", err instanceof Error ? err.message : "unknown error");
    res.status(500).json({ error: "internal" });
  }) satisfies express.ErrorRequestHandler);

  return app;
}
