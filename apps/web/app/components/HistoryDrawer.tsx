"use client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useSwipe } from "../../lib/gestures";
import type { Strings } from "../../lib/i18n";
import { bindBackButton } from "../../lib/telegram";
import { CloseIcon, ComposeIcon } from "./Icons";
import { LogoMark, Wordmark } from "./Logo";

// Past chats in a panel that slides in from the left, as in ChatGPT and Gemini. Closes on a swipe
// left, the overlay, Escape and Telegram's back button. Always mounted so it can slide both ways.

export interface HistoryDrawerProps {
  t: Strings;
  open: boolean;
  canStartNew: boolean;
  onClose: () => void;
  onNewChat: () => void;
  children: ReactNode;
}

export function HistoryDrawer({ t, open, canStartNew, onClose, onNewChat, children }: HistoryDrawerProps) {
  const panelRef = useRef<HTMLElement>(null);
  const [drag, setDrag] = useState(0);

  useSwipe(panelRef, { onLeft: onClose, onDrag: (dx) => setDrag(Math.min(0, dx)), onRelease: () => setDrag(0) }, open);

  useEffect(() => {
    if (!open) return;
    const unbind = bindBackButton(onClose);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      unbind();
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  return (
    <div className={`fixed inset-0 z-40 ${open ? "" : "pointer-events-none"}`} inert={!open} data-testid="history-drawer" data-no-swipe="">
      <button
        type="button"
        aria-label={t.close}
        tabIndex={-1}
        onClick={onClose}
        className={`motion-track absolute inset-0 bg-overlay transition-opacity duration-300 ${open ? "opacity-100" : "opacity-0"}`}
      />
      <aside
        ref={panelRef}
        aria-label={t.chats}
        className="motion-track absolute inset-y-0 left-0 flex w-[85%] max-w-[340px] flex-col rounded-r-[28px] bg-section shadow-float"
        style={{
          transform: open ? `translateX(${drag}px)` : "translateX(-105%)",
          transition: drag ? "none" : "transform 320ms var(--ease-soft)",
          paddingTop: "max(0.75rem, env(safe-area-inset-top))",
        }}
      >
        <div className="flex items-center gap-2 px-4 pb-3">
          <LogoMark size={28} className="rounded-[9px]" />
          <Wordmark name={t.brand} />
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="ml-auto grid h-9 w-9 place-items-center rounded-full text-hint transition-colors active:bg-surface"
          >
            <CloseIcon size={18} />
          </button>
        </div>
        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={onNewChat}
            disabled={!canStartNew}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-button text-[15px] font-medium text-button-fg shadow-accent transition-transform active:scale-[0.98] disabled:opacity-50"
            data-testid="new-chat"
          >
            <ComposeIcon size={18} />
            {t.newChat}
          </button>
        </div>
        <h2 className="px-5 pt-1 pb-1.5 text-[12px] font-medium tracking-wide text-hint uppercase">{t.chats}</h2>
        {children}
      </aside>
    </div>
  );
}
