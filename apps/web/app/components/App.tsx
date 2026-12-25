"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../../lib/api";
import { defaultLang, type Lang, STRINGS } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { getWebApp, isInsideTelegram, openExternal, telegramLanguage } from "../../lib/telegram";
import { BrowseView } from "./BrowseView";
import { ChatView } from "./ChatView";
import { DetailsSheet } from "./DetailsSheet";

type Tab = "chat" | "browse";
const LANG_KEY = "ui-lang";

export function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [lang, setLang] = useState<Lang>("en");
  const [inside, setInside] = useState(true); // assume Telegram until checked, so nothing flashes
  const [name, setName] = useState<string | null>(null);
  const [details, setDetails] = useState<{ card: ListingCard; reason?: string | undefined } | null>(null);
  const t = STRINGS[lang];

  // Browser-only setup after the first render: Telegram, language, who is logged in.
  useEffect(() => {
    const webApp = getWebApp();
    webApp?.ready();
    webApp?.expand();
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

    if (!insideTelegram) return;
    const controller = new AbortController();
    apiFetch("/me", { signal: controller.signal })
      .then(async (res) => (res.ok ? setName(((await res.json()) as { firstName: string }).firstName) : undefined))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const toggleLang = () => {
    const next: Lang = lang === "en" ? "am" : "en";
    setLang(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      // Not kept, still switched.
    }
  };

  const openDetails = useCallback((card: ListingCard, reason?: string) => setDetails({ card, reason }), []);
  const closeDetails = useCallback(() => setDetails(null), []);
  const tabClass = (active: boolean) =>
    `flex-1 border-b-2 py-2 text-sm font-medium ${active ? "border-button text-fg" : "border-transparent text-hint"}`;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col" style={{ height: "var(--tg-viewport-height, 100dvh)" }}>
      <header className="flex items-center justify-between gap-2 px-3 pt-3">
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold">{t.appTitle}</h1>
          {name && (
            <p className="truncate text-[12px] text-hint" data-testid="greeting">
              {t.hi(name)}
            </p>
          )}
        </div>
        <button type="button" onClick={toggleLang} className="shrink-0 rounded-full border border-line px-3 py-1 text-[13px]" data-testid="lang-toggle">
          {t.langToggle}
        </button>
      </header>

      <nav className="mt-2 flex border-b border-line px-3" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "chat"} className={tabClass(tab === "chat")} onClick={() => setTab("chat")} data-testid="tab-chat">
          {t.tabChat}
        </button>
        <button type="button" role="tab" aria-selected={tab === "browse"} className={tabClass(tab === "browse")} onClick={() => setTab("browse")} data-testid="tab-browse">
          {t.tabBrowse}
        </button>
      </nav>

      {/* Both stay mounted so switching tabs keeps the chat and the filters as they were. */}
      <main className={`min-h-0 flex-1 flex-col ${tab === "chat" ? "flex" : "hidden"}`} role="tabpanel">
        <ChatView t={t} insideTelegram={inside} onDetails={openDetails} onOpenPost={openExternal} onOpenBrowse={() => setTab("browse")} />
      </main>
      <main className={`min-h-0 flex-1 flex-col ${tab === "browse" ? "flex" : "hidden"}`} role="tabpanel">
        <BrowseView t={t} onDetails={openDetails} onOpenPost={openExternal} />
      </main>

      {details && <DetailsSheet card={details.card} reason={details.reason} t={t} lang={lang} onClose={closeDetails} onOpenPost={openExternal} />}
    </div>
  );
}
