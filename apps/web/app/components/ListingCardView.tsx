import { ageText, conditionText, hostOf, keySpecsLine, missingSpecs, priceText } from "../../lib/format";
import type { Strings } from "../../lib/i18n";
import type { ListingCard } from "../../lib/listings";

// One listing, the same in the chat and in Browse. Facts come from the database; only `reason`
// (chat) is written by the AI, and it is shown apart from the facts.

export const FRESHNESS_BADGE: Record<ListingCard["freshness"]["label"], string> = {
  recent: "bg-emerald-500/15 text-emerald-600",
  confirm_price: "bg-amber-500/15 text-amber-600",
  possibly_outdated: "bg-rose-500/15 text-rose-600",
  unknown: "bg-surface text-hint",
};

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

  return (
    <article
      className={`rounded-xl border border-line bg-section p-3 shadow-sm ${available === false ? "opacity-60" : ""}`}
      data-testid="listing-card"
      data-listing-id={card.id}
    >
      {available === false && (
        <p className="mb-1.5 inline-block rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-600" data-testid="unavailable">
          {t.noLongerAvailable}
        </p>
      )}
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[15px] leading-snug font-semibold">{card.title}</h3>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${FRESHNESS_BADGE[card.freshness.label]}`}
          data-testid="freshness"
        >
          {t.fresh[card.freshness.label]}
        </span>
      </div>

      <p className="mt-1 text-lg font-bold" data-testid="price">
        {priceText(card, t)}
      </p>
      <p className="text-[13px] text-fg/80" data-testid="specs">
        {specs || t.noSpecs}
      </p>
      <p className="text-[13px] text-hint" data-testid="condition">
        {where}
      </p>
      <p className="text-[12px] text-hint" data-testid="age">
        {ageText(card, t)} · {hostOf(card.url)}
      </p>
      {specs && missing.length > 0 && (
        <p className="mt-1 text-[12px] text-hint" data-testid="unknowns">
          {t.notStatedList(missing.join(", "))}
        </p>
      )}

      {reason && (
        <p className="mt-2 rounded-lg bg-surface px-2.5 py-1.5 text-[13px]" data-testid="reason">
          <span className="font-medium">{t.why}: </span>
          {reason}
        </p>
      )}

      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => onDetails(card, reason)}
          className="flex-1 rounded-lg bg-surface px-3 py-2 text-sm font-medium active:opacity-70"
        >
          {t.details}
        </button>
        <button
          type="button"
          onClick={() => onOpenPost(card.url)}
          className="flex-1 truncate rounded-lg bg-button px-3 py-2 text-sm font-medium text-button-fg active:opacity-80"
          title={card.url}
        >
          {t.openPost}
        </button>
      </div>
    </article>
  );
}
