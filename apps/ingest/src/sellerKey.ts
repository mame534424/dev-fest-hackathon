import { createHmac } from "node:crypto";

// seller_key identifies "the same seller" for dedupe, without storing who they are.
//   Telegram: the channel is the seller      -> "telegram:<channel>"
//   Sites with seller profiles (e.g. jiji)   -> "<source>:<first 32 hex of HMAC-SHA256(salt, "<source>:<id>")>"
// The raw seller ID or profile URL is never stored. The key is never shown to users.

export function telegramSellerKey(channel: string): string {
  const name = channel.trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,64}$/.test(name)) throw new Error("invalid Telegram channel name");
  return `telegram:${name}`;
}

export function hashedSellerKey(source: string, rawSellerId: string, salt: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(source) || source === "telegram") throw new Error("invalid source");
  if (rawSellerId.trim() === "") throw new Error("empty seller id");
  if (salt.length < 16) throw new Error("salt too short");
  const digest = createHmac("sha256", salt).update(`${source}:${rawSellerId.trim()}`).digest("hex");
  return `${source}:${digest.slice(0, 32)}`;
}
