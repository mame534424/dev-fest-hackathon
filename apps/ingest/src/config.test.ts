import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const valid = {
  DATABASE_URL: "postgresql://user:secret@localhost:5432/db",
  SELLER_KEY_SALT: "a-long-enough-salt-value",
};

describe("loadConfig", () => {
  it("accepts a valid environment and applies defaults", () => {
    const config = loadConfig(valid);
    expect(config.INGEST_DELAY_MS).toBe(4000);
    expect(config.MAX_PAGES).toBe(5);
  });

  it("fails when SELLER_KEY_SALT is missing or short", () => {
    expect(() => loadConfig({ DATABASE_URL: valid.DATABASE_URL })).toThrow(/SELLER_KEY_SALT/);
    expect(() => loadConfig({ ...valid, SELLER_KEY_SALT: "short" })).toThrow(/SELLER_KEY_SALT/);
  });

  it("fails when DATABASE_URL is missing", () => {
    expect(() => loadConfig({ SELLER_KEY_SALT: valid.SELLER_KEY_SALT })).toThrow(ConfigError);
  });

  it("never includes secret values in the error message", () => {
    try {
      loadConfig({ DATABASE_URL: "mysql://user:topsecret@host/db", SELLER_KEY_SALT: "shortsalt" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain("topsecret");
      expect((err as Error).message).not.toContain("shortsalt");
    }
  });
});
