"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type ConversationSummary, HistoryError, listConversations, whenText } from "../../lib/history";
import type { Lang, Strings } from "../../lib/i18n";

// The user's past chats (GET /history), newest first. Tapping one opens it in the Chat tab.
// Reloaded every time the tab is opened, so a chat that just happened is there.

export interface HistoryViewProps {
  t: Strings;
  lang: Lang;
  /** True while the History tab is the one on screen. */
  active: boolean;
  insideTelegram: boolean;
  /** Which conversation is being opened right now (to show it as busy). */
  opening: number | null;
  /** Shown above the list when opening a chat failed. */
  openError: string | null;
  onOpen: (conversationId: number) => void;
}

type State = { kind: "loading" } | { kind: "ready" } | { kind: "error"; error: HistoryError["kind"] };

export function HistoryView({ t, lang, active, insideTelegram, opening, openError, onOpen }: HistoryViewProps) {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  /** When the list was fetched: dates are shown relative to it (not read while rendering). */
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);
  const controller = useRef<AbortController | null>(null);

  /** Fetches a page; state changes only when the answer arrives. */
  const fetchPage = useCallback((offset: number) => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    listConversations(offset, ctl.signal)
      .then((page) => {
        setItems((prev) => (offset > 0 ? [...prev, ...page.conversations] : page.conversations));
        setTotal(page.total);
        setFetchedAt(new Date());
        setState({ kind: "ready" });
      })
      .catch((err: unknown) => {
        if ((err as Error).name === "AbortError") return;
        if (offset === 0) setState({ kind: "error", error: err instanceof HistoryError ? err.kind : "server" });
      })
      .finally(() => {
        if (controller.current === ctl) setLoadingMore(false);
      });
    return ctl;
  }, []);

  /** Button presses: show that something is happening, then fetch. */
  const load = (offset: number) => {
    if (offset > 0) setLoadingMore(true);
    else setState({ kind: "loading" });
    fetchPage(offset);
  };

  // Every time the tab is opened, so a chat that just happened is in the list.
  useEffect(() => {
    if (!active || !insideTelegram) return;
    const ctl = fetchPage(0);
    return () => ctl.abort();
  }, [active, insideTelegram, fetchPage]);

  return (
    <div className="flex-1 overflow-y-auto px-3 pt-3 pb-6" data-testid="history">
      {!insideTelegram ? (
        <p className="rounded-lg bg-amber-500/15 px-3 py-2 text-[13px]" data-testid="history-outside-telegram">
          {t.historyNeedsTelegram}
        </p>
      ) : state.kind === "loading" && items.length === 0 ? (
        <p className="text-sm text-hint">{t.historyLoading}</p>
      ) : state.kind === "error" ? (
        <p role="alert" className="rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-danger" data-testid="history-error">
          {state.error === "login" ? t.historyNeedsTelegram : t.historyFailed}{" "}
          {state.error !== "login" && (
            <button type="button" className="font-medium underline" onClick={() => load(0)}>
              {t.retry}
            </button>
          )}
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-hint" data-testid="history-empty">
          {t.historyEmpty}
        </p>
      ) : (
        <>
          {openError && (
            <p role="alert" className="mb-2 rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-danger" data-testid="history-open-error">
              {openError}
            </p>
          )}
          <p className="mb-2 text-[12px] text-hint">{t.historyIntro}</p>
          <ul className="flex flex-col gap-2">
            {items.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => onOpen(c.id)}
                  disabled={opening !== null}
                  className="w-full rounded-xl border border-line bg-section p-3 text-left active:opacity-70 disabled:opacity-60"
                  data-testid="history-item"
                  data-conversation-id={c.id}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="line-clamp-2 text-[15px] font-medium">{c.title}</span>
                    <span className="shrink-0 text-[12px] text-hint">{fetchedAt ? whenText(c.updatedAt, fetchedAt, { today: t.today, yesterday: t.yesterday }, lang) : ""}</span>
                  </div>
                  {c.lastMessage && c.lastMessage !== c.title && <p className="mt-1 line-clamp-2 text-[13px] text-hint">{c.lastMessage}</p>}
                  <p className="mt-1 text-[12px] text-hint">{opening === c.id ? t.openingChat : t.messagesCount(c.messageCount)}</p>
                </button>
              </li>
            ))}
          </ul>
          {items.length < total && (
            <button
              type="button"
              onClick={() => load(items.length)}
              disabled={loadingMore}
              className="mt-3 w-full rounded-xl border border-line px-4 py-2.5 text-sm disabled:opacity-50"
              data-testid="history-more"
            >
              {loadingMore ? t.loading : t.loadMore}
            </button>
          )}
        </>
      )}
    </div>
  );
}
