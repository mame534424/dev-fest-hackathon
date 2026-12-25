"use client";

import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { ChatError, MAX_MESSAGE_LENGTH, sendChat } from "../../lib/chat";
import type { Strings } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { tapFeedback } from "../../lib/telegram";
import { EMPTY_THREAD, loadThread, saveThread, type Thread, type UserMessage } from "../../lib/thread";
import { ArrowUpIcon, RetryIcon } from "./Icons";
import { ListingCardView } from "./ListingCardView";
import { LogoMark } from "./Logo";
import { Welcome } from "./Welcome";

// The chat thread. The conversation lives on the server; lib/thread.ts keeps a copy for the session.

const SLOW_MS = 8000;
const newId = () => Math.random().toString(36).slice(2);

export interface ChatViewProps {
  t: Strings;
  insideTelegram: boolean;
  onDetails: (card: ListingCard, reason?: string) => void;
  onOpenPost: (url: string) => void;
  onOpenBrowse: () => void;
  /** A conversation opened from History, or an empty one for "New chat". A new `nonce` replaces the thread on screen. */
  incoming?: { nonce: number; thread: Thread } | null;
  /** The on-screen keyboard is open: keep the last message in view. */
  keyboardOpen?: boolean;
  /** Tells the app which conversation is on screen and whether a reply is on its way. */
  onStatus?: (status: { conversationId: number | null; pending: boolean; empty: boolean }) => void;
}

export function ChatView({ t, insideTelegram, onDetails, onOpenPost, onOpenBrowse, incoming, keyboardOpen = false, onStatus }: ChatViewProps) {
  const [thread, setThread] = useState<Thread>(EMPTY_THREAD);
  const [restored, setRestored] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Restore after the first render (sessionStorage does not exist on the server).
  useEffect(() => {
    setThread(loadThread(window.sessionStorage));
    setRestored(true);
  }, []);

  useEffect(() => {
    if (restored) saveThread(window.sessionStorage, thread);
  }, [thread, restored]);

  // A conversation opened from History replaces what is on screen; the next message continues it.
  useEffect(() => {
    if (!incoming) return;
    setThread(incoming.thread);
    setDraft("");
  }, [incoming]);

  // Scroll the thread itself (not the page) to the newest message.
  const scrollToEnd = useCallback((smooth: boolean) => {
    const el = threadRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);
  useEffect(() => {
    scrollToEnd(true);
  }, [thread.messages.length, pending, scrollToEnd]);
  // When the keyboard opens the visible area shrinks: jump to the last message.
  useEffect(() => {
    if (keyboardOpen) scrollToEnd(false);
  }, [keyboardOpen, scrollToEnd]);
  useEffect(() => {
    onStatus?.({ conversationId: thread.conversationId, pending, empty: thread.messages.length === 0 });
  }, [onStatus, thread.conversationId, thread.messages.length, pending]);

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
          ...prev,
          conversationId: reply.conversationId,
          messages: [
            ...prev.messages.map((m) => (m.id === messageId && m.role === "user" ? { ...m, status: "sent" as const, error: undefined } : m)),
            { id: newId(), role: "assistant", text: reply.reply, cards: reply.cards, suggestBrowse: reply.suggestBrowse },
          ],
        }));
      } catch (err) {
        const notFound = err instanceof ChatError && err.kind === "not_found";
        setThread((prev) => ({
          ...prev,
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

  const empty = thread.messages.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={threadRef} className="flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-4" role="log" aria-live="polite" data-testid="chat-thread">
        {!insideTelegram && (
          <p className="mb-3 rounded-tile bg-amber-500/12 px-3 py-2 text-[13px]" data-testid="chat-outside-telegram">
            {t.chatNeedsTelegram}
          </p>
        )}
        {thread.fromHistory && !empty && (
          <p className="mx-auto mb-3 w-fit rounded-full bg-section px-3 py-1 text-[12px] text-hint shadow-pill" data-testid="continuing">
            {t.continuing}
          </p>
        )}
        {empty && <Welcome t={t} disabled={pending} onExample={send} />}
        <ol className="flex flex-col gap-4">
          {thread.messages.map((m) =>
            m.role === "user" ? (
              <li key={m.id} className="animate-fade-up flex flex-col items-end gap-1" data-testid="msg-user">
                <p
                  className={`max-w-[82%] rounded-[22px] rounded-br-md bg-bubble px-4 py-2.5 text-[15px] leading-snug whitespace-pre-wrap text-bubble-fg transition-opacity ${
                    m.status === "sending" ? "opacity-60" : ""
                  }`}
                >
                  {m.text}
                </p>
                {m.status === "failed" && (
                  <div className="flex max-w-[85%] items-center gap-2 text-[12px] text-danger" data-testid="msg-failed">
                    <span>{m.error ?? t.chatFailed}</span>
                    <button
                      type="button"
                      onClick={() => retry(m)}
                      disabled={pending}
                      className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-section px-2.5 font-medium text-fg shadow-pill"
                    >
                      <RetryIcon size={13} />
                      {t.retry}
                    </button>
                  </div>
                )}
              </li>
            ) : (
              <li key={m.id} className="animate-fade-up flex flex-col items-start gap-2" data-testid="msg-assistant">
                <div className="flex max-w-[92%] items-end gap-2">
                  <LogoMark size={26} className="mb-0.5 shrink-0 rounded-[8px]" />
                  <p className="rounded-[22px] rounded-bl-md bg-section px-4 py-2.5 text-[15px] leading-snug whitespace-pre-wrap shadow-card">{m.text}</p>
                </div>
                {m.cards.length > 0 && (
                  <div className="flex w-full flex-col gap-3 pt-1" data-testid="msg-cards">
                    {m.cards.map((card) => (
                      <ListingCardView
                        key={card.id}
                        card={card}
                        reason={card.reason}
                        available={card.available}
                        t={t}
                        onDetails={onDetails}
                        onOpenPost={onOpenPost}
                      />
                    ))}
                    <p className="px-1 text-[11px] text-hint">{t.aiNote}</p>
                  </div>
                )}
                {m.suggestBrowse && (
                  <button
                    type="button"
                    onClick={onOpenBrowse}
                    className="ml-8 h-10 rounded-full bg-button px-4 text-[14px] font-medium text-button-fg shadow-accent"
                    data-testid="open-browse"
                  >
                    {t.openBrowse}
                  </button>
                )}
              </li>
            ),
          )}
        </ol>
        {pending && (
          <div className="animate-fade-up mt-4 flex items-end gap-2 text-[13px] text-hint" data-testid="typing" aria-label={t.typing}>
            <LogoMark size={26} twinkle className="mb-0.5 shrink-0 rounded-[8px]" />
            <span className="flex gap-1 rounded-[22px] rounded-bl-md bg-section px-4 py-3 shadow-card">
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-hint" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-hint" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-hint" />
            </span>
            <span className="pb-2">{slow ? t.stillTyping : t.typing}</span>
          </div>
        )}
      </div>
      <form onSubmit={onSubmit} className="px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-testid="chat-form">
        <div className="flex items-end gap-2 rounded-[26px] border border-line bg-section py-1.5 pr-1.5 pl-4 shadow-pill transition-colors focus-within:border-accent">
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, MAX_MESSAGE_LENGTH))}
            onKeyDown={onKeyDown}
            onFocus={() => setTimeout(() => scrollToEnd(false), 250)}
            placeholder={t.chatPlaceholder}
            aria-label={t.chatPlaceholder}
            rows={1}
            maxLength={MAX_MESSAGE_LENGTH}
            enterKeyHint="send"
            className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-base leading-6 outline-none placeholder:text-hint"
            style={{ fieldSizing: "content" } as React.CSSProperties}
          />
          <button
            type="submit"
            disabled={pending || draft.trim() === ""}
            aria-label={t.send}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-button text-button-fg shadow-accent transition-all duration-200 active:scale-90 disabled:bg-stone disabled:shadow-none"
            data-testid="send"
          >
            <ArrowUpIcon size={20} />
          </button>
        </div>
      </form>
    </div>
  );
}
