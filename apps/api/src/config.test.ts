import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const DATABASE_URL = "postgresql://user:secret@localhost:5432/db";
const BOT_TOKEN = "123456789:abcdefghijklmnopqrstuvwxyz_-0123";
const valid = { DATABASE_URL, BOT_TOKEN };

describe("loadConfig", () => {
  it("accepts a valid environment and applies defaults", () => {
    const config = loadConfig(valid);
    expect(config).toMatchObject({
      NODE_ENV: "development",
      PORT: 4000,
      DATABASE_URL,
      BOT_TOKEN,
      DEV_AUTH_BYPASS: false,
      INIT_DATA_MAX_AGE_SEC: 86_400,
      BOT_MODE: "off",
      WEB_ORIGINS: ["http://localhost:3000"],
    });
  });

  it("coerces PORT from a string", () => {
    expect(loadConfig({ ...valid, PORT: "8080" }).PORT).toBe(8080);
  });

  it("fails when DATABASE_URL is missing", () => {
    expect(() => loadConfig({ BOT_TOKEN })).toThrow(ConfigError);
    expect(() => loadConfig({ BOT_TOKEN })).toThrow(/DATABASE_URL/);
  });

  it("fails on a non-postgres DATABASE_URL", () => {
    expect(() => loadConfig({ ...valid, DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
  });

  it("fails on an invalid NODE_ENV or PORT", () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ ...valid, PORT: "abc" })).toThrow(/PORT/);
  });

  it("never includes secret values in the error message", () => {
    try {
      loadConfig({ DATABASE_URL: "mysql://user:topsecret@host/db", BOT_TOKEN: "123456789:topsecrettoken" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain("topsecret");
    }
  });
});

describe("loadConfig: Telegram login", () => {
  it("requires BOT_TOKEN unless DEV_AUTH_BYPASS is on", () => {
    expect(() => loadConfig({ DATABASE_URL })).toThrow(/BOT_TOKEN/);
    expect(loadConfig({ DATABASE_URL, DEV_AUTH_BYPASS: "true" }).DEV_AUTH_BYPASS).toBe(true);
  });

  it("rejects a malformed BOT_TOKEN", () => {
    expect(() => loadConfig({ DATABASE_URL, BOT_TOKEN: "not-a-token" })).toThrow(/BOT_TOKEN/);
  });

  it("refuses DEV_AUTH_BYPASS in production", () => {
    const prod = { ...valid, NODE_ENV: "production", WEB_ORIGIN: "https://app.example.com" };
    expect(() => loadConfig({ ...prod, DEV_AUTH_BYPASS: "true" })).toThrow(/DEV_AUTH_BYPASS.*production/);
    expect(loadConfig({ ...prod, DEV_AUTH_BYPASS: "false" }).DEV_AUTH_BYPASS).toBe(false);
  });

  it("requires WEB_ORIGIN in production and parses a comma-separated list", () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: "production" })).toThrow(/WEB_ORIGIN/);
    const config = loadConfig({ ...valid, WEB_ORIGIN: "https://a.app/, https://b.app" });
    expect(config.WEB_ORIGINS).toEqual(["https://a.app", "https://b.app"]);
  });

  it("rejects too small a INIT_DATA_MAX_AGE_SEC", () => {
    expect(() => loadConfig({ ...valid, INIT_DATA_MAX_AGE_SEC: "5" })).toThrow(/INIT_DATA_MAX_AGE_SEC/);
  });
});

describe("loadConfig: bot", () => {
  const bot = { ...valid, MINI_APP_URL: "https://app.example.com" };

  it("needs nothing extra when the bot is off", () => {
    expect(loadConfig(valid).BOT_MODE).toBe("off");
  });

  it("polling needs BOT_TOKEN and an https MINI_APP_URL", () => {
    expect(loadConfig({ ...bot, BOT_MODE: "polling" }).BOT_MODE).toBe("polling");
    expect(() => loadConfig({ ...valid, BOT_MODE: "polling" })).toThrow(/MINI_APP_URL/);
    expect(() => loadConfig({ ...valid, BOT_MODE: "polling", MINI_APP_URL: "http://localhost:3000" })).toThrow(
      /MINI_APP_URL/,
    );
    expect(() =>
      loadConfig({ DATABASE_URL, DEV_AUTH_BYPASS: "true", BOT_MODE: "polling", MINI_APP_URL: "https://x.app" }),
    ).toThrow(/BOT_TOKEN/);
  });

  it("webhook also needs TELEGRAM_WEBHOOK_SECRET", () => {
    expect(() => loadConfig({ ...bot, BOT_MODE: "webhook" })).toThrow(/TELEGRAM_WEBHOOK_SECRET/);
    expect(() => loadConfig({ ...bot, BOT_MODE: "webhook", TELEGRAM_WEBHOOK_SECRET: "short" })).toThrow(
      /TELEGRAM_WEBHOOK_SECRET/,
    );
    const ok = loadConfig({ ...bot, BOT_MODE: "webhook", TELEGRAM_WEBHOOK_SECRET: "a_long_random_secret_123" });
    expect(ok.BOT_MODE).toBe("webhook");
  });
});

describe("loadConfig: Gemini", () => {
  const KEY_1 = "AIzaSyA_fake_key_number_one_000000000";
  const KEY_2 = "AIzaSyB_fake_key_number_two_000000000";

  it("needs no Gemini settings to start, and defaults to no keys", () => {
    const config = loadConfig(valid);
    expect(config.GEMINI_CHAT_KEYS).toEqual([]);
    expect(config.GEMINI_INGEST_KEYS).toEqual([]);
    expect(config).toMatchObject({ EMBEDDING_DIM: 768, GEMINI_KEY_COOLDOWN_MS: 60_000, GEMINI_REQUEST_TIMEOUT_MS: 30_000 });
    expect(config.GEMINI_CHAT_MODEL).toBeUndefined();
  });

  it("splits comma-separated keys, trims them, and drops blanks and repeats", () => {
    const config = loadConfig({ ...valid, GEMINI_CHAT_KEYS: ` ${KEY_1} , ${KEY_2},, ${KEY_1} `, GEMINI_INGEST_KEYS: KEY_2 });
    expect(config.GEMINI_CHAT_KEYS).toEqual([KEY_1, KEY_2]);
    expect(config.GEMINI_INGEST_KEYS).toEqual([KEY_2]);
  });

  it("rejects a key that is too short or has spaces, without printing it", () => {
    for (const bad of ["short", `${KEY_1} ${KEY_2}`]) {
      try {
        loadConfig({ ...valid, GEMINI_CHAT_KEYS: bad });
        expect.unreachable();
      } catch (err) {
        expect((err as Error).message).toMatch(/GEMINI_CHAT_KEYS/);
        expect((err as Error).message).not.toContain("short");
        expect((err as Error).message).not.toContain(KEY_1);
      }
    }
  });

  it("accepts model ids and rejects ones with spaces or quotes", () => {
    const ok = loadConfig({ ...valid, GEMINI_CHAT_MODEL: "gemini-flash-latest", GEMINI_EMBED_MODEL: "models/gemini-embedding-001" });
    expect(ok.GEMINI_CHAT_MODEL).toBe("gemini-flash-latest");
    expect(() => loadConfig({ ...valid, GEMINI_CHAT_MODEL: '"gemini flash"' })).toThrow(/GEMINI_CHAT_MODEL/);
  });

  it("insists on 768 dimensions because the database column is vector(768)", () => {
    expect(loadConfig({ ...valid, EMBEDDING_DIM: "768" }).EMBEDDING_DIM).toBe(768);
    expect(() => loadConfig({ ...valid, EMBEDDING_DIM: "3072" })).toThrow(/EMBEDDING_DIM.*768/);
  });

  it("rejects a cooldown or timeout under one second", () => {
    expect(() => loadConfig({ ...valid, GEMINI_KEY_COOLDOWN_MS: "10" })).toThrow(/GEMINI_KEY_COOLDOWN_MS/);
    expect(() => loadConfig({ ...valid, GEMINI_REQUEST_TIMEOUT_MS: "10" })).toThrow(/GEMINI_REQUEST_TIMEOUT_MS/);
  });
});
