"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useSwipe, useViewport } from "../../lib/gestures";
import { getConversation, HistoryError } from "../../lib/history";
import { defaultLang, type Lang, STRINGS } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { bindBackButton, getWebApp, isInsideTelegram, keepOpenOnSwipe, openExternal, selectionFeedback, syncTheme, telegramLanguage } from "../../lib/telegram";
import { EMPTY_THREAD, type Thread, threadFromHistory } from "../../lib/thread";
import { BrowseView } from "./BrowseView";
import { ChatView } from "./ChatView";
import { DetailsSheet } from "./DetailsSheet";
import { HistoryDrawer } from "./HistoryDrawer";
import { HistoryView } from "./HistoryView";
import { ChatIcon, ComposeIcon, GridIcon, MenuIcon } from "./Icons";
import { LogoMark, Wordmark } from "./Logo";

// The Mini App shell: header, Chat and Browse side by side (swipe or tap to switch), the chat
// history drawer and the listing details sheet.

type Tab = "chat" | "browse";
type ChatStatus = { conversationId: number | null; pending: boolean; empty: boolean };

const LANG_KEY = "ui-lang";

export function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [lang, setLang] = useState<Lang>("en");
  const [inside, setInside] = useState(true); // assume Telegram until checked, so nothing flashes
  const [name, setName] = useState<string | null>(null);
  const [details, setDetails] = useState<{ card: ListingCard; reason?: string | undefined } | null>(null);
  const [incoming, setIncoming] = useState<{ nonce: number; thread: Thread } | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chat, setChat] = useState<ChatStatus>({ conversationId: null, pending: false, empty: true });
  const [drag, setDrag] = useState(0);
  const swipeArea = useRef<HTMLDivElement>(null);
  const { height, keyboardOpen } = useViewport();
  const t = STRINGS[lang];

  // Browser-only setup after the first render: Telegram, theme, language, who is logged in.
  useEffect(() => {
    const webApp = getWebApp();
    webApp?.ready();
    webApp?.expand();
    keepOpenOnSwipe();
    const unsyncTheme = syncTheme();
    const insideTelegram = isInsideTelegram();
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LANG_KEY);
    } catch {
      // Storage blocked: use Telegram's language.
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading browser-only state once
    setInside(insideTelegram);
    setLang(saved === "am" || saved === "en" ? saved : defaultLang(telegramLanguage()));
    if (!insideTelegram) return unsyncTheme;
    const controller = new AbortController();
    apiFetch("/me", { signal: controller.signal })
      .then(async (res) => (res.ok ? setName(((await res.json()) as { firstName: string }).firstName) : undefined))
      .catch(() => {});
    return () => {
      controller.abort();
      unsyncTheme();
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const toggleLang = () => {
    const next: Lang = lang === "en" ? "am" : "en";
    selectionFeedback();
    setLang(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      // Not kept, still switched.
    }
  };

  const goTo = useCallback((next: Tab) => {
    setTab((current) => {
      if (current !== next) selectionFeedback();
      return next;
    });
  }, []);

  const openDrawer = useCallback(() => {
    setOpenError(null);
    setDrawerOpen(true);
    selectionFeedback();
  }, []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  /** Opens a past conversation in the chat; the next message continues it. */
  const openConversation = useCallback(
    async (conversationId: number) => {
      setOpening(conversationId);
      setOpenError(null);
      try {
        const conversation = await getConversation(conversationId);
        setIncoming({ nonce: Date.now(), thread: threadFromHistory(conversation) });
        setTab("chat");
        setDrawerOpen(false);
      } catch (err) {
        const kind = err instanceof HistoryError ? err.kind : "server";
        setOpenError(kind === "not_found" ? t.chatNotFound : kind === "login" ? t.historyNeedsTelegram : t.historyFailed);
      } finally {
        setOpening(null);
      }
    },
    [t],
  );

  const newChat = useCallback(() => {
    if (chat.pending) return;
    setIncoming({ nonce: Date.now(), thread: EMPTY_THREAD });
    setTab("chat");
    setDrawerOpen(false);
  }, [chat.pending]);

  const openDetails = useCallback((card: ListingCard, reason?: string) => setDetails({ card, reason }), []);
  const closeDetails = useCallback(() => setDetails(null), []);

  // Telegram's back button on Browse goes back to the chat (the sheet and drawer bind their own).
  useEffect(() => {
    if (tab !== "browse" || details || drawerOpen) return;
    return bindBackButton(() => setTab("chat"));
  }, [tab, details, drawerOpen]);

  // Chat: swipe right opens the chats, swipe left goes to Browse. Browse: swipe right goes back.
  useSwipe(swipeArea, {
    onDrag: (dx) => setDrag(tab === "chat" ? Math.min(0, dx) : Math.max(0, dx)),
    onLeft: () => tab === "chat" && goTo("browse"),
    onRight: () => (tab === "browse" ? goTo("chat") : openDrawer()),
    onRelease: () => setDrag(0),
  });

  const offset = tab === "browse" ? -50 : 0;
  const tabs: { id: Tab; label: string; Icon: typeof ChatIcon }[] = [
    { id: "chat", label: t.tabChat, Icon: ChatIcon },
    { id: "browse", label: t.tabBrowse, Icon: GridIcon },
  ];
  const iconButton = "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-section text-fg shadow-pill transition-transform duration-150 active:scale-90";

  return (
    <div
      className="relative mx-auto flex w-full max-w-md flex-col overflow-hidden"
      style={{ height: height ? `${height}px` : "var(--tg-viewport-height, 100dvh)" }}
      data-keyboard={keyboardOpen ? "open" : undefined}
    >
      <header className="flex items-center gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <button type="button" onClick={openDrawer} aria-label={t.openChats} className={iconButton} data-testid="open-history">
          <MenuIcon size={20} />
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <LogoMark size={30} className="shrink-0 rounded-[9px]" />
          <div className="min-w-0">
            <h1 className="truncate leading-none">
              <Wordmark name={t.brand} />
              <span className="sr-only"> {t.appTitle}</span>
            </h1>
            <p className="mt-0.5 truncate text-[11px] text-hint" data-testid={name ? "greeting" : undefined}>
              {name ? t.hi(name) : t.brandTagline}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={toggleLang}
          className="h-10 shrink-0 rounded-full border border-line bg-section px-3.5 text-[13px] font-medium shadow-pill transition-transform active:scale-95"
          data-testid="lang-toggle"
        >
          {t.langToggle}
        </button>
        {tab === "chat" && !chat.empty && (
          <button type="button" onClick={newChat} disabled={chat.pending} aria-label={t.newChat} className={`${iconButton} animate-fade-in disabled:opacity-40`}>
            <ComposeIcon size={19} />
          </button>
        )}
      </header>

      {/* Hidden while typing so the input and the last message have the room. */}
      {!keyboardOpen && (
        <nav className="relative mx-3 mb-1 grid grid-cols-2 rounded-full bg-section p-1 shadow-pill" role="tablist">
          <span
            aria-hidden="true"
            className="motion-track absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-fg transition-transform duration-300 ease-soft"
            style={{ transform: tab === "browse" ? "translateX(100%)" : "translateX(0)" }}
          />
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => goTo(id)}
              className={`relative z-10 flex h-9 items-center justify-center gap-1.5 rounded-full text-[14px] font-medium transition-colors duration-300 ${tab === id ? "text-bg" : "text-hint"}`}
              data-testid={`tab-${id}`}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
        </nav>
      )}

      <div ref={swipeArea} className="relative min-h-0 flex-1 overflow-hidden" style={{ touchAction: "pan-y" }}>
        {/* Both stay mounted so switching keeps the chat and the filters as they were. */}
        <div
          className="motion-track flex h-full w-[200%]"
          style={{
            transform: `translateX(calc(${offset}% + ${drag}px))`,
            transition: drag ? "none" : "transform 340ms var(--ease-soft)",
          }}
        >
          <section className="flex h-full w-1/2 min-w-0 flex-col" role="tabpanel" aria-label={t.tabChat} inert={tab !== "chat"}>
            <ChatView
              t={t}
              insideTelegram={inside}
              incoming={incoming}
              keyboardOpen={keyboardOpen}
              onStatus={setChat}
              onDetails={openDetails}
              onOpenPost={openExternal}
              onOpenBrowse={() => goTo("browse")}
            />
          </section>
          <section className="flex h-full w-1/2 min-w-0 flex-col" role="tabpanel" aria-label={t.tabBrowse} inert={tab !== "browse"}>
            <BrowseView t={t} onDetails={openDetails} onOpenPost={openExternal} />
          </section>
        </div>
      </div>

      <HistoryDrawer t={t} open={drawerOpen} canStartNew={!chat.pending} onClose={closeDrawer} onNewChat={newChat}>
        <HistoryView
          t={t}
          lang={lang}
          active={drawerOpen}
          currentId={chat.conversationId}
          insideTelegram={inside}
          opening={opening}
          openError={openError}
          onOpen={(id) => void openConversation(id)}
        />
      </HistoryDrawer>

      {details && <DetailsSheet card={details.card} reason={details.reason} t={t} lang={lang} onClose={closeDetails} onOpenPost={openExternal} />}
    </div>
  );
}
