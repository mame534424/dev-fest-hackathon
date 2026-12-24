import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const valid = { DATABASE_URL: "postgresql://user:secret@localhost:5432/db" };

describe("loadConfig", () => {
  it("accepts a valid environment and applies defaults", () => {
    const config = loadConfig(valid);
    expect(config).toEqual({ NODE_ENV: "development", PORT: 4000, DATABASE_URL: valid.DATABASE_URL });
  });

  it("coerces PORT from a string", () => {
    expect(loadConfig({ ...valid, PORT: "8080" }).PORT).toBe(8080);
  });

  it("fails when DATABASE_URL is missing", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it("fails on a non-postgres DATABASE_URL", () => {
    expect(() => loadConfig({ DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
  });

  it("fails on an invalid NODE_ENV or PORT", () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ ...valid, PORT: "abc" })).toThrow(/PORT/);
  });

  it("never includes secret values in the error message", () => {
    try {
      loadConfig({ DATABASE_URL: "mysql://user:topsecret@host/db" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain("topsecret");
    }
  });
});
