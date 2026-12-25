import { ageText, conditionText, hostOf, keySpecsLine, missingSpecs, priceText } from "../../lib/format";
import type { Strings } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";
import { CATEGORY_ICON, ExternalIcon } from "./Icons";

// One listing, the same in the chat and in Browse. Facts come from the database; only `reason`
// (chat) is written by the AI, and it is shown apart from the facts.

export const FRESHNESS_BADGE: Record<ListingCard["freshness"]["label"], string> = {
  recent: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  confirm_price: "bg-amber-500/14 text-amber-600 dark:text-amber-400",
  possibly_outdated: "bg-rose-500/12 text-rose-600 dark:text-rose-400",
  unknown: "bg-surface text-hint",
};

export function FreshnessBadge({ card, t }: { card: ListingCard; t: Strings }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${FRESHNESS_BADGE[card.freshness.label]}`}
      data-testid="freshness"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {t.fresh[card.freshness.label]}
    </span>
  );
}

export interface ListingCardViewProps {
  card: ListingCard;
  t: Strings;
  reason?: string | undefined;
  /** False for an old card (History) whose listing has sold or gone. Undefined: available. */
  available?: boolean | undefined;
  onDetails: (card: ListingCard, reason?: string) => void;
  onOpenPost: (url: string) => void;
}

export function ListingCardView({ card, t, reason, available, onDetails, onOpenPost }: ListingCardViewProps) {
  const specs = keySpecsLine(card, t);
  const missing = missingSpecs(card, t);
  const where = [conditionText(card.condition, t), card.location, card.store?.name].filter(Boolean).join(" · ");
  const Icon = CATEGORY_ICON[card.category] ?? CATEGORY_ICON.LAPTOP;
  return (
    <article
      className={`animate-fade-up rounded-card bg-section p-4 shadow-card ${available === false ? "opacity-60" : ""}`}
      data-testid="listing-card"
      data-listing-id={card.id}
    >
      {available === false && (
        <p className="mb-2 inline-block rounded-full bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400" data-testid="unavailable">
          {t.noLongerAvailable}
        </p>
      )}
      <div className="flex items-start gap-3">
        <div className="grid h-11 w-11 shrink-0 place-items-center rounded-tile bg-surface text-fg" aria-hidden="true">
          <Icon size={22} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-[15px] leading-snug font-medium">{card.title}</h3>
            <FreshnessBadge card={card} t={t} />
          </div>
          <p className="tracking-title mt-0.5 text-lg font-semibold" data-testid="price">
            {priceText(card, t)}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-0.5">
        <p className="text-[13px] text-fg/85" data-testid="specs">
          {specs || t.noSpecs}
        </p>
        <p className="text-[13px] text-hint" data-testid="condition">
          {where}
        </p>
        <p className="text-[12px] text-hint" data-testid="age">
          {ageText(card, t)} · {hostOf(card.url)}
        </p>
        {specs && missing.length > 0 && (
          <p className="text-[12px] text-hint" data-testid="unknowns">
            {t.notStatedList(missing.join(", "))}
          </p>
        )}
      </div>
      {reason && (
        <p className="mt-3 rounded-tile bg-accent-soft px-3 py-2 text-[13px] leading-snug" data-testid="reason">
          <span className="font-medium text-accent">{t.why}: </span>
          {reason}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => onDetails(card, reason)}
          className="h-10 flex-1 rounded-full bg-surface px-3 text-[14px] font-medium transition-transform duration-150 active:scale-[0.97]"
        >
          {t.details}
        </button>
        <button
          type="button"
          onClick={() => onOpenPost(card.url)}
          className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-button px-3 text-[14px] font-medium text-button-fg transition-transform duration-150 active:scale-[0.97]"
          title={card.url}
        >
          <span className="truncate">{t.openPost}</span>
          <ExternalIcon size={16} className="shrink-0" />
        </button>
      </div>
    </article>
  );
}
