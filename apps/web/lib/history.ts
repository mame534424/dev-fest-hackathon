import { apiFetch } from "./api";
import type { ChatCard } from "./chat";

// GET /history and GET /history/:id (see apps/api/src/routes/history.ts).

export interface ConversationSummary {
  id: number;
  title: string;
  lastMessage: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface HistoryCard extends ChatCard {
  /** False when the listing has sold or is no longer offered. */
  available: boolean;
}

export interface HistoryConversation {
  id: number;
  createdAt: string;
  updatedAt: string;
  messages: { id: number; role: "user" | "assistant"; text: string; cards: HistoryCard[]; createdAt: string }[];
}

export class HistoryError extends Error {
  constructor(readonly kind: "login" | "not_found" | "rate_limited" | "server" | "network") {
    super(kind);
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await apiFetch(path, signal ? { signal } : {});
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new HistoryError("network");
  }
  if (res.ok) return (await res.json()) as T;
  if (res.status === 401) throw new HistoryError("login");
  if (res.status === 404) throw new HistoryError("not_found");
  if (res.status === 429) throw new HistoryError("rate_limited");
  throw new HistoryError("server");
}

export const PAGE_SIZE = 20;

export function listConversations(offset: number, signal?: AbortSignal) {
  return getJson<{ conversations: ConversationSummary[]; total: number }>(`/history?limit=${PAGE_SIZE}&offset=${offset}`, signal);
}

export function getConversation(id: number, signal?: AbortSignal) {
  return getJson<HistoryConversation>(`/history/${id}`, signal);
}

/** "Today 14:05", "Yesterday", "Dec 20". Times are shown in the phone's own time zone. */
export function whenText(iso: string, now: Date, labels: { today: string; yesterday: string }, lang: "en" | "am"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  const locale = lang === "am" ? "en-GB" : "en-US";
  if (days <= 0) return `${labels.today} ${date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  if (days === 1) return labels.yesterday;
  return date.toLocaleDateString(locale, { month: "short", day: "numeric", ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}
