import type { RequestHandler } from "express";
import { verifyInitData } from "../auth/verifyInitData.ts";
import type { UserStore } from "../db/userStore.ts";

export interface AuthUser {
  /** users.id in our database. */
  id: number;
  telegramId: number;
  /** From the verified initData of this request; not stored. */
  firstName: string;
  language: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export interface AuthOptions {
  botToken: string | undefined;
  maxAgeSec: number;
  userStore: UserStore;
  /** Local development only. Config refuses this in production. */
  devBypass: boolean;
}

/** Telegram id of the fixed user used when DEV_AUTH_BYPASS=true. */
export const DEV_TELEGRAM_ID = 1;

/**
 * Requires `Authorization: tma <initData>`, verifies it, and sets `req.user`.
 * The user id is only ever taken from verified data, never from the request body or query.
 */
export function requireTelegramUser(options: AuthOptions): RequestHandler {
  const { botToken, maxAgeSec, userStore, devBypass } = options;

  return async (req, res, next) => {
    if (devBypass) {
      const stored = await userStore.upsertByTelegramId({ telegramId: DEV_TELEGRAM_ID, language: "en" });
      req.user = { id: stored.id, telegramId: stored.telegramId, firstName: "Dev", language: stored.language };
      return next();
    }

    const header = req.get("authorization") ?? "";
    const space = header.indexOf(" ");
    const scheme = space === -1 ? header : header.slice(0, space);
    const initData = space === -1 ? "" : header.slice(space + 1).trim();
    if (scheme.toLowerCase() !== "tma" || !initData) {
      return res.status(401).json({ error: "unauthorized", reason: "missing_credentials" });
    }
    if (!botToken) {
      // Config prevents this; fail closed if it ever happens.
      return res.status(401).json({ error: "unauthorized", reason: "auth_not_configured" });
    }

    const result = verifyInitData(initData, botToken, maxAgeSec);
    if (!result.ok) {
      return res.status(401).json({ error: "unauthorized", reason: result.reason });
    }

    const stored = await userStore.upsertByTelegramId({
      telegramId: result.user.id,
      language: result.user.languageCode,
    });
    req.user = {
      id: stored.id,
      telegramId: stored.telegramId,
      firstName: result.user.firstName,
      language: stored.language,
    };
    next();
  };
}
