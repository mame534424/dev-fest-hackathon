import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { DEV_TELEGRAM_ID } from "../middleware/requireTelegramUser.ts";
import { fakeUserStore, testDeps, validInitData } from "../test-helpers.ts";

const tma = (initData: string) => `tma ${initData}`;

describe("GET /me", () => {
  it("returns 401 with no Authorization header", async () => {
    const res = await request(createApp(testDeps())).get("/me");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "unauthorized", reason: "missing_credentials" });
  });

  it("returns 401 for another auth scheme", async () => {
    const res = await request(createApp(testDeps())).get("/me").set("Authorization", "Bearer abc");
    expect(res.status).toBe(401);
  });

  it("returns 401 for a tampered signature and creates no user", async () => {
    const store = fakeUserStore();
    const params = new URLSearchParams(validInitData());
    params.set("user", JSON.stringify({ id: 7, first_name: "Mallory" }));
    const res = await request(createApp(testDeps({}, store))).get("/me").set("Authorization", tma(params.toString()));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("bad_hash");
    expect(store.users).toHaveLength(0);
  });

  it("returns 401 for expired initData", async () => {
    const old = Math.floor(Date.now() / 1000) - 86_400 * 2;
    const res = await request(createApp(testDeps())).get("/me").set("Authorization", tma(validInitData({ authDate: old })));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("expired");
  });

  it("returns the user for valid initData and creates the user once", async () => {
    const store = fakeUserStore();
    const app = createApp(testDeps({}, store));
    const header = tma(validInitData({ id: 42, firstName: "Abebe", languageCode: "am" }));

    const first = await request(app).get("/me").set("Authorization", header);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ id: 1, firstName: "Abebe", language: "am" });

    const second = await request(app).get("/me").set("Authorization", header);
    expect(second.body.id).toBe(1);
    expect(store.users).toHaveLength(1);
  });

  it("gives two Telegram users two different ids", async () => {
    const app = createApp(testDeps());
    const a = await request(app).get("/me").set("Authorization", tma(validInitData({ id: 1001, firstName: "A" })));
    const b = await request(app).get("/me").set("Authorization", tma(validInitData({ id: 1002, firstName: "B" })));
    expect(a.body.id).not.toBe(b.body.id);
  });

  it("ignores a user id sent in the query or body", async () => {
    const res = await request(createApp(testDeps()))
      .get("/me?userId=999&telegramId=999")
      .set("Authorization", tma(validInitData({ id: 42 })));
    expect(res.body.id).toBe(1);
  });

  it("fails closed when no bot token is configured and bypass is off", async () => {
    const res = await request(createApp(testDeps({ BOT_TOKEN: undefined })))
      .get("/me")
      .set("Authorization", tma(validInitData()));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("auth_not_configured");
  });

  describe("with DEV_AUTH_BYPASS=true", () => {
    it("acts as the fixed dev user without a header", async () => {
      const store = fakeUserStore();
      const res = await request(createApp(testDeps({ DEV_AUTH_BYPASS: true, BOT_TOKEN: undefined }, store))).get("/me");
      expect(res.status).toBe(200);
      expect(res.body.firstName).toBe("Dev");
      expect(store.users[0]?.telegramId).toBe(DEV_TELEGRAM_ID);
    });
  });
});

describe("CORS", () => {
  it("allows the configured web origin and sends no allow header to others", async () => {
    const app = createApp(testDeps({ WEB_ORIGINS: ["https://app.example.com"] }));
    const allowed = await request(app).options("/me").set("Origin", "https://app.example.com").set("Access-Control-Request-Method", "GET").set("Access-Control-Request-Headers", "authorization");
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.example.com");
    expect(allowed.headers["access-control-allow-headers"]?.toLowerCase()).toContain("authorization");

    const denied = await request(app).get("/health").set("Origin", "https://evil.example.com");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
