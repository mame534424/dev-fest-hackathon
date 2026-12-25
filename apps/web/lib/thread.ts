import type { ChatCard } from "./chat";
import type { HistoryConversation } from "./history";

// The chat thread as the Chat screen holds it. The conversation itself lives on the server; this is
// the copy on screen, kept in sessionStorage so a reload of the Mini App does not lose it.

export interface UserMessage {
  id: string;
  role: "user";
  text: string;
  status: "sending" | "sent" | "failed";
  error?: string | undefined;
}

export type ThreadCard = ChatCard & { available?: boolean };

export interface AssistantMessage {
  id: string;
  role: "assistant";
  text: string;
  cards: ThreadCard[];
  suggestBrowse: boolean;
}

export type Message = UserMessage | AssistantMessage;

export interface Thread {
  conversationId: number | null;
  messages: Message[];
  /** Opened from History (shows a short note at the top). */
  fromHistory?: boolean;
}

export const EMPTY_THREAD: Thread = { conversationId: null, messages: [] };
const STORAGE_KEY = "chat-thread:v1";

export function loadThread(storage: Pick<Storage, "getItem"> | undefined): Thread {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Thread;
      if (!Array.isArray(parsed.messages)) return EMPTY_THREAD;
      // A message that was being sent when the page closed did not get an answer.
      const messages = parsed.messages.map((m) => (m.role === "user" && m.status === "sending" ? { ...m, status: "failed" as const } : m));
      return { conversationId: typeof parsed.conversationId === "number" ? parsed.conversationId : null, messages, ...(parsed.fromHistory ? { fromHistory: true } : {}) };
    }
  } catch {
    // Unreadable copy: start fresh.
  }
  return EMPTY_THREAD;
}

export function saveThread(storage: Pick<Storage, "setItem"> | undefined, thread: Thread): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(thread));
  } catch {
    // Storage full or blocked: the thread still works, it just is not kept on reload.
  }
}

/** A conversation from GET /history/:id as a thread the Chat screen can show and continue. */
export function threadFromHistory(conversation: HistoryConversation): Thread {
  return {
    conversationId: conversation.id,
    fromHistory: true,
    messages: conversation.messages.map((m): Message =>
      m.role === "user"
        ? { id: `h${m.id}`, role: "user", text: m.text, status: "sent" }
        : { id: `h${m.id}`, role: "assistant", text: m.text, cards: m.cards, suggestBrowse: false },
    ),
  };
}
