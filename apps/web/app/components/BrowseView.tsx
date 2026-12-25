"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { Strings } from "../../lib/i18n";
import { type ListingCard, SearchError, type SearchInput, type SearchResponse, searchListings } from "../../lib/listings";
import { ListingCardView } from "./ListingCardView";

// Browse with filters (GET /listings). Filters are hard limits on the server. The optional text only
// changes the order; it needs the Telegram login, so outside Telegram it is dropped with a notice.

const PAGE = 10;

export interface BrowseViewProps {
  t: Strings;
  onDetails: (card: ListingCard, reason?: string) => void;
  onOpenPost: (url: string) => void;
}

type Notice = "no_login" | "unavailable" | null;

export function BrowseView({ t, onDetails, onOpenPost }: BrowseViewProps) {
  const [form, setForm] = useState({ category: "laptop", budgetMax: "", minRamGb: "", q: "" });
  const [applied, setApplied] = useState<SearchInput>({ category: "laptop" });
  const [cards, setCards] = useState<ListingCard[]>([]);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const controller = useRef<AbortController | null>(null);

  /** One page. A text search refused for lack of login is retried without the text. */
  const fetchPage = useCallback(async (input: SearchInput, signal: AbortSignal): Promise<{ result: SearchResponse; notice: Notice; used: SearchInput }> => {
    try {
      const r = await searchListings({ ...input, limit: PAGE }, signal);
      return { result: r, notice: r.meta.rankingNote ? "unavailable" : null, used: input };
    } catch (err) {
      if (err instanceof SearchError && err.kind === "login" && input.q) {
        const withoutText = { ...input, q: undefined };
        return { result: await searchListings({ ...withoutText, limit: PAGE }, signal), notice: "no_login", used: withoutText };
      }
      throw err;
    }
  }, []);

  const run = useCallback(
    (input: SearchInput, append: boolean) => {
      controller.current?.abort();
      const ctl = new AbortController();
      controller.current = ctl;
      setLoading(true);
      setFailed(false);
      fetchPage(input, ctl.signal)
        .then(({ result: r, notice: n, used }) => {
          setResult(r);
          setNotice(n);
          setApplied(used);
          setCards((prev) => (append ? [...prev, ...r.listings] : r.listings));
        })
        .catch((err: unknown) => {
          if ((err as Error).name === "AbortError") return;
          setFailed(true);
          if (!append) {
            setCards([]);
            setResult(null);
          }
        })
        .finally(() => {
          if (controller.current === ctl) setLoading(false);
        });
    },
    [fetchPage],
  );

  // First page: laptops, newest first.
  useEffect(() => {
    const ctl = new AbortController();
    controller.current = ctl;
    fetchPage({ category: "laptop" }, ctl.signal)
      .then(({ result: r }) => {
        setResult(r);
        setCards(r.listings);
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError") setFailed(true);
      })
      .finally(() => {
        if (controller.current === ctl) setLoading(false);
      });
    return () => ctl.abort();
  }, [fetchPage]);

  const submit = (e?: FormEvent, includeUnstatedSpecs = false) => {
    e?.preventDefault();
    run({ ...form, includeUnstatedSpecs, offset: 0 }, false);
  };

  const hidden = result?.meta.hiddenBySpecUnknown ?? 0;
  const notStated = result?.meta.conditionNotStated ?? 0;
  const field = "w-full rounded-lg border border-line bg-section px-2.5 py-2 text-base outline-none focus:border-button";

  return (
    <div className="flex-1 overflow-y-auto px-3 pt-3 pb-6" data-testid="browse">
      <form onSubmit={(e) => submit(e)} className="flex flex-col gap-2" data-testid="browse-form">
        <div className="grid grid-cols-3 gap-2">
          <label className="flex flex-col gap-1 text-[12px] text-hint">
            {t.category}
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className={`${field} text-fg`} aria-label={t.category}>
              <option value="">{t.anyCategory}</option>
              <option value="laptop">{t.laptop}</option>
              <option value="phone">{t.phone}</option>
              <option value="tv">{t.tv}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-hint">
            {t.maxPrice}
            <input
              value={form.budgetMax}
              onChange={(e) => setForm({ ...form, budgetMax: e.target.value.replace(/\D/g, "").slice(0, 9) })}
              inputMode="numeric"
              placeholder={t.maxPricePlaceholder}
              aria-label={t.maxPrice}
              className={`${field} text-fg`}
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-hint">
            {t.minRam}
            <select value={form.minRamGb} onChange={(e) => setForm({ ...form, minRamGb: e.target.value })} className={`${field} text-fg`} aria-label={t.minRam}>
              <option value="">{t.anyRam}</option>
              <option value="8">8 GB+</option>
              <option value="16">16 GB+</option>
              <option value="32">32 GB+</option>
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1 text-[12px] text-hint">
          {t.searchText}
          <input
            value={form.q}
            onChange={(e) => setForm({ ...form, q: e.target.value.slice(0, 300) })}
            placeholder={t.searchTextPlaceholder}
            aria-label={t.searchText}
            className={`${field} text-fg`}
          />
        </label>
        <button type="submit" disabled={loading} className="rounded-xl bg-button px-4 py-2.5 text-sm font-semibold text-button-fg disabled:opacity-50" data-testid="browse-submit">
          {loading ? t.searching : t.search}
        </button>
      </form>

      {result && (
        <div className="mt-3 flex flex-col gap-1 text-[12px] text-hint" data-testid="browse-summary">
          <p>
            {t.showing(cards.length, result.total)} · {result.meta.ranking === "semantic" ? t.orderSemantic : t.orderNewest}
          </p>
          {notice === "no_login" && <p className="text-amber-700">{t.rankingNoLogin}</p>}
          {notice === "unavailable" && <p className="text-amber-700">{t.rankingUnavailable}</p>}
          {notStated > 0 && <p>{t.conditionNotStatedCount(notStated)}</p>}
          {hidden > 0 && (
            <p className="text-amber-700" data-testid="hidden-unstated">
              {t.hiddenUnstated(hidden)}{" "}
              <button type="button" className="font-medium underline" onClick={() => submit(undefined, true)}>
                {t.includeThem}
              </button>
            </p>
          )}
        </div>
      )}

      {failed && (
        <p role="alert" className="mt-3 rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-danger" data-testid="browse-error">
          {t.browseFailed}{" "}
          <button type="button" className="font-medium underline" onClick={() => run({ ...applied, offset: 0 }, false)}>
            {t.retry}
          </button>
        </p>
      )}

      <div className="mt-3 flex flex-col gap-3">
        {cards.map((card) => (
          <ListingCardView key={card.id} card={card} t={t} onDetails={onDetails} onOpenPost={onOpenPost} />
        ))}
      </div>

      {!loading && !failed && result && cards.length === 0 && (
        <p className="mt-4 text-sm text-hint" data-testid="no-results">
          {t.noResults}
        </p>
      )}

      {result && cards.length < result.total && (
        <button
          type="button"
          disabled={loading}
          onClick={() => run({ ...applied, offset: cards.length }, true)}
          className="mt-4 w-full rounded-xl border border-line px-4 py-2.5 text-sm disabled:opacity-50"
          data-testid="show-more"
        >
          {loading ? t.loading : t.showMore}
        </button>
      )}
    </div>
  );
}
