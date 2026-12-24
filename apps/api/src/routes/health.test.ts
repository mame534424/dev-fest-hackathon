import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { testDeps } from "../test-helpers.ts";

describe("GET /health", () => {
  it("returns 200 with status ok", async () => {
    const res = await request(createApp(testDeps())).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("needs no login", async () => {
    const res = await request(createApp(testDeps({ BOT_TOKEN: "123456789:abcdefghijklmnopqrstuvwxyz" }))).get("/health");
    expect(res.status).toBe(200);
  });

  it("returns a JSON 404 for unknown routes", async () => {
    const res = await request(createApp(testDeps())).get("/nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not_found" });
  });
});
