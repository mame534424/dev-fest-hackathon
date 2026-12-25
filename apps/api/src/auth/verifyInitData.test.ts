import { describe, expect, it } from "vitest";
import { signInitData, TEST_BOT_TOKEN, validInitData } from "../test-helpers.ts";
import { verifyInitData } from "./verifyInitData.ts";

const DAY = 86_400;
const now = new Date("2026-12-24T12:00:00Z");
const nowSec = Math.floor(now.getTime() / 1000);

function userField(extra: Record<string, unknown> = {}) {
  return JSON.stringify({ id: 42, first_name: "Abebe", language_code: "am", ...extra });
}

describe("verifyInitData", () => {
  it("accepts valid initData and returns the user", () => {
    const raw = validInitData({ id: 42, firstName: "Abebe", languageCode: "am", authDate: nowSec - 10 });
    const result = verifyInitData(raw, TEST_BOT_TOKEN, DAY, now);
    expect(result).toEqual({
      ok: true,
      authDate: new Date((nowSec - 10) * 1000),
      user: { id: 42, firstName: "Abebe", username: null, languageCode: "am" },
    });
  });

  it("accepts Amharic names and optional username", () => {
    const raw = signInitData({
      auth_date: String(nowSec),
      user: userField({ first_name: "አበበ", username: "abebe_k" }),
    });
    const result = verifyInitData(raw, TEST_BOT_TOKEN, DAY, now);
    expect(result.ok && result.user.firstName).toBe("አበበ");
    expect(result.ok && result.user.username).toBe("abebe_k");
  });

  it("rejects a tampered field (user id changed after signing)", () => {
    const raw = validInitData({ id: 42, authDate: nowSec });
    const params = new URLSearchParams(raw);
    params.set("user", userField({ id: 7 }));
    expect(verifyInitData(params.toString(), TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects a wrong hash", () => {
    const params = new URLSearchParams(validInitData({ authDate: nowSec }));
    params.set("hash", "0".repeat(64));
    expect(verifyInitData(params.toString(), TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects a hash that is not 64 hex characters", () => {
    const params = new URLSearchParams(validInitData({ authDate: nowSec }));
    params.set("hash", "abc");
    expect(verifyInitData(params.toString(), TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects data signed by a different bot token", () => {
    const raw = validInitData({ authDate: nowSec }, "999999999:another_bot_token_0123456789abcdef");
    expect(verifyInitData(raw, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects a missing hash", () => {
    const params = new URLSearchParams(validInitData({ authDate: nowSec }));
    params.delete("hash");
    expect(verifyInitData(params.toString(), TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "missing_hash" });
  });

  it("rejects an old auth_date", () => {
    const raw = validInitData({ authDate: nowSec - DAY - 1 });
    expect(verifyInitData(raw, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "expired" });
  });

  it("accepts auth_date exactly at the age limit", () => {
    const raw = validInitData({ authDate: nowSec - DAY });
    expect(verifyInitData(raw, TEST_BOT_TOKEN, DAY, now).ok).toBe(true);
  });

  it("rejects an auth_date far in the future but allows small clock drift", () => {
    expect(verifyInitData(validInitData({ authDate: nowSec + 3600 }), TEST_BOT_TOKEN, DAY, now)).toEqual({
      ok: false,
      reason: "future",
    });
    expect(verifyInitData(validInitData({ authDate: nowSec + 30 }), TEST_BOT_TOKEN, DAY, now).ok).toBe(true);
  });

  it("rejects a missing or non-numeric auth_date (even when correctly signed)", () => {
    const missing = signInitData({ user: userField() });
    expect(verifyInitData(missing, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "missing_auth_date" });
    const bad = signInitData({ auth_date: "yesterday", user: userField() });
    expect(verifyInitData(bad, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "missing_auth_date" });
  });

  it("rejects a missing user", () => {
    const raw = signInitData({ auth_date: String(nowSec) });
    expect(verifyInitData(raw, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "missing_user" });
  });

  it("rejects invalid user JSON or a user without an id", () => {
    const broken = signInitData({ auth_date: String(nowSec), user: "{not json" });
    expect(verifyInitData(broken, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "invalid_user" });
    const noId = signInitData({ auth_date: String(nowSec), user: JSON.stringify({ first_name: "A" }) });
    expect(verifyInitData(noId, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "invalid_user" });
    const badId = signInitData({ auth_date: String(nowSec), user: userField({ id: -5 }) });
    expect(verifyInitData(badId, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "invalid_user" });
  });

  it("rejects a repeated key (ambiguous data)", () => {
    const raw = `${validInitData({ authDate: nowSec })}&auth_date=1`;
    expect(verifyInitData(raw, TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "malformed" });
  });

  it("rejects an empty string and garbage", () => {
    expect(verifyInitData("", TEST_BOT_TOKEN, DAY, now)).toEqual({ ok: false, reason: "missing_hash" });
    expect(verifyInitData("%%%not-a-query", TEST_BOT_TOKEN, DAY, now).ok).toBe(false);
  });

  it("treats extra signed fields (e.g. signature, chat_type) as part of the signed data", () => {
    const raw = signInitData({
      auth_date: String(nowSec),
      user: userField(),
      chat_type: "sender",
      chat_instance: "-1234567890",
      signature: "abc_DEF-123",
    });
    expect(verifyInitData(raw, TEST_BOT_TOKEN, DAY, now).ok).toBe(true);
  });
});
