import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import type { IngestRunner, IngestStatus } from "../ingest/ingestRunner.ts";
import { testDeps } from "../test-helpers.ts";
import { sameSecret } from "./internalIngest.ts";

const SECRET = "test_ingest_secret_0123456789abcdef";

function fakeRunner(): IngestRunner & { starts: number } {
  let running = false;
  const status = (): IngestStatus => ({
    outcome: running ? "running" : "never_run", running, startedAt: running ? "2026-12-25T15:00:00.000Z" : null,
    finishedAt: null, exitCode: null, summary: null, tail: [],
  });
  const runner = {
    starts: 0,
    start() {
      if (running) return { started: false, status: status() };
      running = true;
      runner.starts += 1;
      return { started: true, status: status() };
    },
    status,
    stop() {},
  };
  return runner;
}

function app(runner = fakeRunner()) {
  return { runner, app: createApp({ ...testDeps(), ingest: { runner, secret: SECRET } }) };
}

describe("POST /internal/ingest", () => {
  it("starts a run with the right secret", async () => {
    const { app: a, runner } = app();
    const res = await request(a).post("/internal/ingest").set("X-Ingest-Secret", SECRET);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "started", run: { running: true } });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(runner.starts).toBe(1);
  });

  it("answers 409 while a run is going", async () => {
    const { app: a, runner } = app();
    await request(a).post("/internal/ingest").set("X-Ingest-Secret", SECRET);
    const res = await request(a).post("/internal/ingest").set("X-Ingest-Secret", SECRET);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "already_running", run: { startedAt: "2026-12-25T15:00:00.000Z" } });
    expect(runner.starts).toBe(1);
  });

  it.each([
    ["no secret", undefined],
    ["a wrong secret", "wrong_secret_0123456789abcdef0123"],
    ["a longer secret that starts with the right one", `${SECRET}x`],
  ])("answers 401 with %s and starts nothing", async (_name, secret) => {
    const { app: a, runner } = app();
    const req = request(a).post("/internal/ingest");
    const res = await (secret === undefined ? req : req.set("X-Ingest-Secret", secret));
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "unauthorized" });
    expect(runner.starts).toBe(0);
  });

  it("does not take the secret from the query string", async () => {
    const { app: a, runner } = app();
    const res = await request(a).post(`/internal/ingest?secret=${SECRET}`);
    expect(res.status).toBe(401);
    expect(runner.starts).toBe(0);
  });
});

describe("GET /internal/ingest/status", () => {
  it("returns the run with the right secret", async () => {
    const res = await request(app().app).get("/internal/ingest/status").set("X-Ingest-Secret", SECRET);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      run: { outcome: "never_run", running: false, startedAt: null, finishedAt: null, exitCode: null, summary: null, tail: [] },
    });
  });

  it("answers 401 without the secret", async () => {
    const res = await request(app().app).get("/internal/ingest/status");
    expect(res.status).toBe(401);
  });
});

describe("without INGEST_SECRET", () => {
  it("the routes do not exist", async () => {
    const a = createApp(testDeps());
    expect((await request(a).post("/internal/ingest").set("X-Ingest-Secret", SECRET)).status).toBe(404);
    expect((await request(a).get("/internal/ingest/status")).status).toBe(404);
  });
});

describe("sameSecret", () => {
  it("matches only the exact secret", () => {
    expect(sameSecret(SECRET, SECRET)).toBe(true);
    expect(sameSecret(SECRET.slice(0, -1), SECRET)).toBe(false);
    expect(sameSecret("", SECRET)).toBe(false);
  });
});
