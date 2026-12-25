"use client";

import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { ChatError, type ChatCard, MAX_MESSAGE_LENGTH, sendChat } from "../../lib/chat";
import type { Strings } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { tapFeedback } from "../../lib/telegram";
import { ListingCardView } from "./ListingCardView";

// The chat thread. The conversation lives on the server; this keeps a copy of the thread for the
// current session (sessionStorage), so a reload of the Mini App does not lose it.

interface UserMessage {
  id: string;
  role: "user";
  text: string;
  status: "sending" | "sent" | "failed";
  error?: string;
}
interface AssistantMessage {
  id: string;
  role: "assistant";
  text: string;
  cards: ChatCard[];
  suggestBrowse: boolean;
}
type Message = UserMessage | AssistantMessage;

interface Thread {
  conversationId: number | null;
  messages: Message[];
}

const STORAGE_KEY = "chat-thread:v1";
const SLOW_MS = 8000;
const newId = () => Math.random().toString(36).slice(2);

function loadThread(): Thread {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Thread;
      // A message that was being sent when the page closed did not get an answer.
      const messages = parsed.messages.map((m) => (m.role === "user" && m.status === "sending" ? { ...m, status: "failed" as const } : m));
      return { conversationId: parsed.conversationId ?? null, messages };
    }
  } catch {
    // Unreadable copy: start fresh.
  }
  return { conversationId: null, messages: [] };
}

export interface ChatViewProps {
  t: Strings;
  insideTelegram: boolean;
  onDetails: (card: ListingCard, reason?: string) => void;
  onOpenPost: (url: string) => void;
  onOpenBrowse: () => void;
}

export function ChatView({ t, insideTelegram, onDetails, onOpenPost, onOpenBrowse }: ChatViewProps) {
  const [thread, setThread] = useState<Thread>({ conversationId: null, messages: [] });
  const [restored, setRestored] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Restore after the first render (sessionStorage does not exist on the server).
  useEffect(() => {
    const saved = loadThread();
    setThread(saved);
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!restored) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(thread));
    } catch {
      // Storage full or blocked: the thread still works, it just is not kept on reload.
    }
  }, [thread, restored]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [thread.messages.length, pending]);

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [pending]);

  const errorText = useCallback(
    (err: unknown): string => {
      if (!(err instanceof ChatError)) return t.chatFailed;
      switch (err.kind) {
        case "login":
          return t.chatNeedsTelegram;
        case "expired":
          return t.sessionExpired;
        case "rate_limited":
          return t.tooManyMessages(err.retryAfterSec ?? 30);
        case "not_found":
          return t.chatNotFound;
        default:
          return t.chatFailed;
      }
    },
    [t],
  );

  const deliver = useCallback(
    async (messageId: string, text: string, conversationId: number | null) => {
      setPending(true);
      try {
        const reply = await sendChat({ message: text, conversationId });
        setThread((prev) => ({
          conversationId: reply.conversationId,
          messages: [
            ...prev.messages.map((m) => (m.id === messageId && m.role === "user" ? { ...m, status: "sent" as const, error: undefined } : m)),
            { id: newId(), role: "assistant", text: reply.reply, cards: reply.cards, suggestBrowse: reply.suggestBrowse },
          ],
        }));
      } catch (err) {
        const notFound = err instanceof ChatError && err.kind === "not_found";
        setThread((prev) => ({
          // The server no longer knows this conversation: the retry starts a new one.
          conversationId: notFound ? null : prev.conversationId,
          messages: prev.messages.map((m) => (m.id === messageId && m.role === "user" ? { ...m, status: "failed" as const, error: errorText(err) } : m)),
        }));
      } finally {
        setPending(false);
      }
    },
    [errorText],
  );

  const send = (text: string) => {
    const message = text.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (!message || pending) return;
    tapFeedback();
    const id = newId();
    setThread((prev) => ({ ...prev, messages: [...prev.messages, { id, role: "user", text: message, status: "sending" }] }));
    setDraft("");
    void deliver(id, message, thread.conversationId);
  };

  const retry = (m: UserMessage) => {
    if (pending) return;
    setThread((prev) => ({ ...prev, messages: prev.messages.map((x) => (x.id === m.id ? { ...m, status: "sending" as const, error: undefined } : x)) }));
    void deliver(m.id, m.text, thread.conversationId);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  };

  const startOver = () => {
    if (pending) return;
    setThread({ conversationId: null, messages: [] });
    inputRef.current?.focus();
  };

  const empty = thread.messages.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-3 pt-3 pb-4" role="log" aria-live="polite" data-testid="chat-thread">
        {!insideTelegram && (
          <p className="mb-3 rounded-lg bg-amber-500/15 px-3 py-2 text-[13px]" data-testid="chat-outside-telegram">
            {t.chatNeedsTelegram}
          </p>
        )}

        {empty && (
          <div className="mt-2 flex flex-col gap-3" data-testid="chat-empty">
            <p className="text-[15px]">{t.chatIntro}</p>
            <p className="text-[13px] text-hint">{t.chatExamplesTitle}</p>
            <div className="flex flex-wrap gap-2">
              {t.chatExamples.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => send(example)}
                  disabled={pending}
                  className="rounded-full border border-line bg-section px-3 py-1.5 text-[13px] active:opacity-70"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        <ol className="flex flex-col gap-3">
          {thread.messages.map((m) =>
            m.role === "user" ? (
              <li key={m.id} className="flex flex-col items-end gap-1" data-testid="msg-user">
                <p className={`max-w-[85%] rounded-2xl rounded-br-md bg-button px-3 py-2 text-[15px] whitespace-pre-wrap text-button-fg ${m.status === "sending" ? "opacity-70" : ""}`}>
                  {m.text}
                </p>
                {m.status === "failed" && (
                  <div className="flex max-w-[85%] items-center gap-2 text-[12px] text-danger" data-testid="msg-failed">
                    <span>{m.error ?? t.chatFailed}</span>
                    <button type="button" onClick={() => retry(m)} disabled={pending} className="font-medium underline">
                      {t.retry}
                    </button>
                  </div>
                )}
              </li>
            ) : (
              <li key={m.id} className="flex flex-col items-start gap-2" data-testid="msg-assistant">
                <p className="max-w-[90%] rounded-2xl rounded-bl-md bg-surface px-3 py-2 text-[15px] whitespace-pre-wrap">{m.text}</p>
                {m.cards.length > 0 && (
                  <div className="flex w-full flex-col gap-2" data-testid="msg-cards">
                    {m.cards.map((card) => (
                      <ListingCardView key={card.id} card={card} reason={card.reason} t={t} onDetails={onDetails} onOpenPost={onOpenPost} />
                    ))}
                    <p className="text-[11px] text-hint">{t.aiNote}</p>
                  </div>
                )}
                {m.suggestBrowse && (
                  <button type="button" onClick={onOpenBrowse} className="rounded-lg bg-button px-3 py-1.5 text-sm font-medium text-button-fg" data-testid="open-browse">
                    {t.openBrowse}
                  </button>
                )}
              </li>
            ),
          )}
        </ol>

        {pending && (
          <div className="mt-3 flex items-center gap-2 text-[13px] text-hint" data-testid="typing" aria-label={t.typing}>
            <span className="flex gap-1 rounded-2xl bg-surface px-3 py-2.5">
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-hint" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-hint" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-hint" />
            </span>
            <span>{slow ? t.stillTyping : t.typing}</span>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={onSubmit} className="flex items-end gap-2 border-t border-line bg-bg px-3 py-2" data-testid="chat-form">
        {!empty && (
          <button type="button" onClick={startOver} disabled={pending} className="mb-1 shrink-0 rounded-full bg-surface px-2.5 py-1.5 text-[12px]" data-testid="new-chat">
            {t.newChat}
          </button>
        )}
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value.slice(0, MAX_MESSAGE_LENGTH))}
          onKeyDown={onKeyDown}
          placeholder={t.chatPlaceholder}
          aria-label={t.chatPlaceholder}
          rows={1}
          maxLength={MAX_MESSAGE_LENGTH}
          className="max-h-32 min-h-[40px] flex-1 resize-none rounded-2xl border border-line bg-section px-3 py-2 text-base outline-none focus:border-button"
          style={{ fieldSizing: "content" } as React.CSSProperties}
        />
        <button
          type="submit"
          disabled={pending || draft.trim() === ""}
          className="mb-0.5 shrink-0 rounded-full bg-button px-4 py-2 text-sm font-semibold text-button-fg disabled:opacity-40"
          data-testid="send"
        >
          {t.send}
        </button>
      </form>
    </div>
  );
}
