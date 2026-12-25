import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

// Telegram Mini App login check. Telegram signs the data it gives the page (`initData`)
// with a key derived from the bot token. We recompute the signature on the server, so a
// user id sent by the frontend is only trusted if this check passes.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

export interface TelegramUser {
  id: number;
  firstName: string;
  username: string | null;
  languageCode: string | null;
}

export type InitDataFailure =
  | "malformed" // not a query string, or a key appears twice
  | "missing_hash"
  | "bad_hash" // signature does not match: tampered data or a different bot
  | "missing_auth_date"
  | "expired"
  | "future"
  | "missing_user"
  | "invalid_user";

export type VerifyInitDataResult =
  | { ok: true; user: TelegramUser; authDate: Date }
  | { ok: false; reason: InitDataFailure };

const userSchema = z.object({
  id: z.number().int().positive().safe(),
  first_name: z.string().min(1),
  username: z.string().optional(),
  language_code: z.string().optional(),
});

const HASH_HEX = /^[0-9a-f]{64}$/i;
// Allow a little clock difference between Telegram and this server.
const FUTURE_TOLERANCE_SEC = 60;

/**
 * Verifies `initData` from `window.Telegram.WebApp.initData`.
 * Pure: no I/O. `now` is injectable so tests control the clock.
 */
export function verifyInitData(
  raw: string,
  botToken: string,
  maxAgeSec: number,
  now: Date = new Date(),
): VerifyInitDataResult {
  const params = new URLSearchParams(raw);
  const fields = new Map<string, string>();
  for (const [key, value] of params) {
    if (fields.has(key)) return { ok: false, reason: "malformed" };
    fields.set(key, value);
  }

  const hash = fields.get("hash");
  if (!hash) return { ok: false, reason: "missing_hash" };
  if (!HASH_HEX.test(hash)) return { ok: false, reason: "bad_hash" };
  fields.delete("hash");

  const dataCheckString = [...fields.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheckString).digest();
  const received = Buffer.from(hash, "hex");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return { ok: false, reason: "bad_hash" };
  }

  // The signature is valid from here on, so the fields below were issued by Telegram.
  const authDateRaw = fields.get("auth_date");
  if (!authDateRaw || !/^\d+$/.test(authDateRaw)) return { ok: false, reason: "missing_auth_date" };
  const authDateSec = Number(authDateRaw);
  const nowSec = Math.floor(now.getTime() / 1000);
  if (authDateSec > nowSec + FUTURE_TOLERANCE_SEC) return { ok: false, reason: "future" };
  if (nowSec - authDateSec > maxAgeSec) return { ok: false, reason: "expired" };

  const userRaw = fields.get("user");
  if (!userRaw) return { ok: false, reason: "missing_user" };
  let userJson: unknown;
  try {
    userJson = JSON.parse(userRaw);
  } catch {
    return { ok: false, reason: "invalid_user" };
  }
  const parsed = userSchema.safeParse(userJson);
  if (!parsed.success) return { ok: false, reason: "invalid_user" };

  return {
    ok: true,
    authDate: new Date(authDateSec * 1000),
    user: {
      id: parsed.data.id,
      firstName: parsed.data.first_name,
      username: parsed.data.username ?? null,
      languageCode: parsed.data.language_code ?? null,
    },
  };
}
