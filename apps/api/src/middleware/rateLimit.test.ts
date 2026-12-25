import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { rateLimit } from "./rateLimit.ts";

function appWith(max: number, clock: { t: number }) {
  const app = express();
  app.use(
    rateLimit({
      windowMs: 60_000,
      max,
      key: (req) => req.get("x-user") ?? undefined,
      now: () => clock.t,
    }),
  );
  app.get("/", (_req, res) => void res.json({ ok: true }));
  return app;
}

describe("rateLimit", () => {
  it("allows `max` requests per window, then answers 429 with Retry-After", async () => {
    const clock = { t: 1_000_000 };
    const app = appWith(3, clock);
    for (let i = 0; i < 3; i++) expect((await request(app).get("/").set("x-user", "a")).status).toBe(200);

    clock.t += 10_000;
    const blocked = await request(app).get("/").set("x-user", "a");
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: "rate_limited", retryAfterSec: 50 });
    expect(blocked.headers["retry-after"]).toBe("50");
  });

  it("counts each user separately", async () => {
    const clock = { t: 0 };
    const app = appWith(1, clock);
    expect((await request(app).get("/").set("x-user", "a")).status).toBe(200);
    expect((await request(app).get("/").set("x-user", "b")).status).toBe(200);
    expect((await request(app).get("/").set("x-user", "a")).status).toBe(429);
  });

  it("starts a new window once the old one ends", async () => {
    const clock = { t: 0 };
    const app = appWith(1, clock);
    await request(app).get("/").set("x-user", "a");
    expect((await request(app).get("/").set("x-user", "a")).status).toBe(429);
    clock.t += 60_000;
    expect((await request(app).get("/").set("x-user", "a")).status).toBe(200);
  });

  it("does not limit requests that have no key", async () => {
    const app = appWith(1, { t: 0 });
    for (let i = 0; i < 5; i++) expect((await request(app).get("/")).status).toBe(200);
  });
});
