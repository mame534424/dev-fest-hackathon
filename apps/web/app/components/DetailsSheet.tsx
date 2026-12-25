"use client";

import { useEffect, useRef } from "react";
import { allSpecs, conditionText, dateText, hostOf, priceText, sellerClaimLines, sellerQuestions } from "../../lib/format";
import type { Lang, Strings } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { bindBackButton } from "../../lib/telegram";
import { FRESHNESS_BADGE } from "./ListingCardView";

export interface DetailsSheetProps {
  card: ListingCard;
  reason?: string | undefined;
  t: Strings;
  lang: Lang;
  onClose: () => void;
  onOpenPost: (url: string) => void;
}

/** Full facts of one listing and what to ask the seller. Closes with Telegram's back button, Escape or ✕. */
export function DetailsSheet({ card, reason, t, lang, onClose, onOpenPost }: DetailsSheetProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const unbind = bindBackButton(onClose);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      unbind();
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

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

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-labelledby="details-title" data-testid="details-sheet">
      <button type="button" aria-label={t.close} className="absolute inset-0 bg-black/40" onClick={onClose} tabIndex={-1} />
      <div className="relative max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-bg px-4 pt-3 pb-6 shadow-xl">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" />
        <div className="flex items-start justify-between gap-3">
          <h2 id="details-title" className="text-lg leading-snug font-semibold">
            {card.title}
          </h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={t.close} className="rounded-full bg-surface px-2.5 py-1 text-sm">
            ✕
          </button>
        </div>
        <div className="mt-1 flex items-center gap-2">
          <span className="text-xl font-bold">{priceText(card, t)}</span>
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${FRESHNESS_BADGE[card.freshness.label]}`}>{t.fresh[card.freshness.label]}</span>
        </div>

        {reason && (
          <p className="mt-3 rounded-lg bg-surface px-3 py-2 text-sm">
            <span className="font-medium">{t.why}: </span>
            {reason}
          </p>
        )}

        <h3 className="mt-4 mb-1 text-sm font-semibold">{t.specs}</h3>
        <dl className="divide-y divide-line rounded-lg border border-line text-sm" data-testid="spec-table">
          {allSpecs(card, t).map((row) => (
            <div key={row.label} className="flex justify-between gap-3 px-3 py-2">
              <dt className="text-hint">{row.label}</dt>
              <dd className={`text-right ${row.known ? "" : "text-hint italic"}`}>{row.value}</dd>
            </div>
          ))}
        </dl>

        <dl className="mt-3 divide-y divide-line rounded-lg border border-line text-sm" data-testid="fact-table">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3 px-3 py-2">
              <dt className="text-hint">{label}</dt>
              <dd className={`text-right ${value === t.notStated ? "text-hint italic" : ""}`}>{value}</dd>
            </div>
          ))}
        </dl>

        {claims.length > 0 && (
          <section className="mt-4" data-testid="seller-says">
            <h3 className="text-sm font-semibold">{t.sellerSays}</h3>
            <p className="text-[12px] text-hint">{t.sellerSaysNote}</p>
            <ul className="mt-1 list-disc pl-5 text-sm">
              {claims.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        )}

        <section className="mt-4" data-testid="seller-questions">
          <h3 className="text-sm font-semibold">{t.askSeller}</h3>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {sellerQuestions(card, t).map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </section>

        <p className="mt-4 text-[12px] text-hint">{t.disclaimer}</p>
        <button
          type="button"
          onClick={() => onOpenPost(card.url)}
          className="mt-3 w-full rounded-xl bg-button px-4 py-3 font-medium text-button-fg active:opacity-80"
        >
          {t.openPost} · {hostOf(card.url)}
        </button>
      </div>
    </div>
  );
}
