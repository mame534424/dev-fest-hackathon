"use client";
import { type TouchEvent, useEffect, useRef, useState } from "react";
import { allSpecs, conditionText, dateText, hostOf, priceText, sellerClaimLines, sellerQuestions } from "../../lib/format";
import type { Lang, Strings } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { bindBackButton } from "../../lib/telegram";
import { CATEGORY_ICON, CloseIcon, ExternalIcon } from "./Icons";
import { FreshnessBadge } from "./ListingCardView";

export interface DetailsSheetProps {
  card: ListingCard;
  reason?: string | undefined;
  t: Strings;
  lang: Lang;
  onClose: () => void;
  onOpenPost: (url: string) => void;
}

const CLOSE_DRAG_PX = 110;

/**
 * Full facts of one listing and what to ask the seller. Closes with a drag down on the top part,
 * Telegram's back button, Escape, the overlay or ✕.
 */
export function DetailsSheet({ card, reason, t, lang, onClose, onOpenPost }: DetailsSheetProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [drag, setDrag] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef<number | null>(null);

  useEffect(() => {
    const unbind = bindBackButton(onClose);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      unbind();
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const onTouchStart = (e: TouchEvent) => {
    dragStart.current = e.touches[0]?.clientY ?? null;
    setDragging(true);
  };
  const onTouchMove = (e: TouchEvent) => {
    const y = e.touches[0]?.clientY;
    if (dragStart.current === null || y === undefined) return;
    setDrag(Math.max(0, y - dragStart.current));
  };
  const onTouchEnd = () => {
    if (drag > CLOSE_DRAG_PX) onClose();
    else setDrag(0);
    dragStart.current = null;
    setDragging(false);
  };

  const claims = sellerClaimLines(card.sellerClaims);
  const facts: [string, string][] = [
    [t.price, card.priceEtb === null ? t.notStated : priceText(card, t)],
    [t.condition, card.condition === "UNKNOWN" ? t.notStated : conditionText(card.condition, t)],
    [t.location, card.location ?? t.notStated],
    [t.warranty, card.warranty ?? t.notStated],
    ...(card.store ? ([[t.store, card.store.name]] as [string, string][]) : []),
    [t.postDate, dateText(card.postedAt, lang) ?? t.notStated],
    ...(card.lastSeenAt ? ([[t.lastSeen, dateText(card.lastSeenAt, lang) ?? t.notStated]] as [string, string][]) : []),
    [t.source, hostOf(card.url)],
  ];
  const Icon = CATEGORY_ICON[card.category] ?? CATEGORY_ICON.LAPTOP;
  const table = "divide-y divide-line overflow-hidden rounded-tile bg-surface text-[14px]";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-labelledby="details-title" data-testid="details-sheet" data-no-swipe="">
      <button
        type="button"
        aria-label={t.close}
        className="animate-fade-in absolute inset-0 bg-overlay transition-opacity"
        style={{ opacity: Math.max(0.2, 1 - drag / 400) }}
        onClick={onClose}
        tabIndex={-1}
      />
      <div
        className="animate-sheet-up relative flex max-h-[90dvh] w-full max-w-md flex-col rounded-t-[28px] bg-section shadow-float"
        style={{ transform: drag ? `translateY(${drag}px)` : undefined, transition: !dragging ? "transform 220ms var(--ease-soft)" : "none" }}
      >
        <div className="shrink-0 touch-none px-5 pt-2.5" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
          <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-stone" />
          <div className="flex items-start gap-3">
            <div className="grid h-12 w-12 shrink-0 place-items-center rounded-tile bg-surface" aria-hidden="true">
              <Icon size={24} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 id="details-title" className="tracking-title text-[17px] leading-snug font-semibold">
                {card.title}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="tracking-title text-xl font-semibold">{priceText(card, t)}</span>
                <FreshnessBadge card={card} t={t} />
              </div>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label={t.close}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-hint transition-transform active:scale-90"
            >
              <CloseIcon size={18} />
            </button>
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {reason && (
            <p className="mb-4 rounded-tile bg-accent-soft px-3 py-2.5 text-[14px] leading-snug">
              <span className="font-medium text-accent">{t.why}: </span>
              {reason}
            </p>
          )}
          <h3 className="mb-2 text-[12px] font-medium tracking-wide text-hint uppercase">{t.specs}</h3>
          <dl className={table} data-testid="spec-table">
            {allSpecs(card, t).map((row) => (
              <div key={row.label} className="flex justify-between gap-3 px-3.5 py-2.5">
                <dt className="text-hint">{row.label}</dt>
                <dd className={`text-right ${row.known ? "" : "text-hint italic"}`}>{row.value}</dd>
              </div>
            ))}
          </dl>
          <dl className={`mt-3 ${table}`} data-testid="fact-table">
            {facts.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3 px-3.5 py-2.5">
                <dt className="text-hint">{label}</dt>
                <dd className={`text-right ${value === t.notStated ? "text-hint italic" : ""}`}>{value}</dd>
              </div>
            ))}
          </dl>
          {claims.length > 0 && (
            <section className="mt-5" data-testid="seller-says">
              <h3 className="text-[14px] font-semibold">{t.sellerSays}</h3>
              <p className="text-[12px] text-hint">{t.sellerSaysNote}</p>
              <ul className="mt-1.5 list-disc pl-5 text-[14px]">
                {claims.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          )}
          <section className="mt-5" data-testid="seller-questions">
            <h3 className="text-[14px] font-semibold">{t.askSeller}</h3>
            <ul className="mt-2 flex flex-col gap-1.5 text-[14px]">
              {sellerQuestions(card, t).map((q) => (
                <li key={q} className="rounded-tile border border-line px-3 py-2">
                  {q}
                </li>
              ))}
            </ul>
          </section>
          <p className="mt-4 text-[12px] text-hint">{t.disclaimer}</p>
          <button
            type="button"
            onClick={() => onOpenPost(card.url)}
            className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-button px-4 text-[15px] font-medium text-button-fg shadow-accent transition-transform active:scale-[0.98]"
          >
            {t.openPost} · {hostOf(card.url)}
            <ExternalIcon size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}
