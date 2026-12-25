"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { Strings } from "../../lib/i18n";
import { type ListingCard, SearchError, type SearchInput, type SearchResponse, searchListings } from "../../lib/listings";
import { selectionFeedback } from "../../lib/telegram";
import { Dropdown } from "./Dropdown";
import { ArrowRightIcon, GridIcon, LaptopIcon, PhoneIcon, SearchIcon, TvIcon } from "./Icons";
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

  type Form = typeof form;
  const submit = (e?: FormEvent, includeUnstatedSpecs = false, next: Form = form) => {
    e?.preventDefault();
    run({ ...next, includeUnstatedSpecs, offset: 0 }, false);
  };
  /** Category and RAM apply at once; price and text apply on Search. */
  const pick = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    submit(undefined, false, next);
  };

  const hidden = result?.meta.hiddenBySpecUnknown ?? 0;
  const notStated = result?.meta.conditionNotStated ?? 0;
  const categories = [
    { value: "", label: t.anyCategory, Icon: GridIcon },
    { value: "laptop", label: t.laptop, Icon: LaptopIcon },
    { value: "phone", label: t.phone, Icon: PhoneIcon },
    { value: "tv", label: t.tv, Icon: TvIcon },
  ];
  const ramOptions = [
    { value: "", label: t.anyRam },
    { value: "8", label: "8 GB+" },
    { value: "16", label: "16 GB+" },
    { value: "32", label: "32 GB+" },
  ];
  const pill = "rounded-full border shadow-pill transition-colors duration-200";

  return (
    <div className="flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-6" data-testid="browse">
      <form onSubmit={(e) => submit(e)} className="flex flex-col gap-2.5" data-testid="browse-form">
        <div className={`flex h-[52px] items-center gap-2 pr-1.5 pl-4 ${pill} border-line bg-section focus-within:border-accent`}>
          <SearchIcon size={19} className="shrink-0 text-hint" />
          <input
            value={form.q}
            onChange={(e) => setForm({ ...form, q: e.target.value.slice(0, 300) })}
            placeholder={t.searchPill}
            aria-label={t.searchText}
            enterKeyHint="search"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-hint"
          />
          <button
            type="submit"
            disabled={loading}
            aria-label={loading ? t.searching : t.search}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-button text-button-fg shadow-accent transition-transform active:scale-90 disabled:opacity-70"
            data-testid="browse-submit"
          >
            {loading ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-button-fg/40 border-t-button-fg" /> : <ArrowRightIcon size={19} />}
          </button>
        </div>

        <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3 py-0.5" role="radiogroup" aria-label={t.category}>
          {categories.map(({ value, label, Icon }) => {
            const on = form.category === value;
            return (
              <button
                key={value || "any"}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  if (on) return;
                  selectionFeedback();
                  pick({ category: value });
                }}
                className={`flex h-10 shrink-0 items-center gap-1.5 pr-4 pl-3 text-[14px] font-medium ${pill} ${on ? "border-fg bg-fg text-bg" : "border-line bg-section text-fg"}`}
              >
                <Icon size={17} />
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex gap-2">
          <label className={`flex h-11 min-w-0 flex-1 items-center gap-1.5 px-4 ${pill} border-line bg-section focus-within:border-accent`}>
            <input
              value={form.budgetMax}
              onChange={(e) => setForm({ ...form, budgetMax: e.target.value.replace(/\D/g, "").slice(0, 9) })}
              inputMode="numeric"
              enterKeyHint="search"
              placeholder={t.maxPrice}
              aria-label={t.maxPrice}
              className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-[14px] placeholder:text-hint"
            />
            {form.budgetMax && <span className="shrink-0 text-[12px] font-medium text-hint">ETB</span>}
          </label>
          <Dropdown label={t.minRam} value={form.minRamGb} options={ramOptions} onChange={(minRamGb) => pick({ minRamGb })} align="right" testId="ram-dropdown" />
        </div>
      </form>

      {result && (
        <div className="mt-4 flex flex-col gap-1 px-1 text-[12px] text-hint" data-testid="browse-summary">
          <p>
            <span className="font-medium text-fg">{t.showing(cards.length, result.total)}</span> · {result.meta.ranking === "semantic" ? t.orderSemantic : t.orderNewest}
          </p>
          {notice === "no_login" && <p className="text-amber-700 dark:text-amber-400">{t.rankingNoLogin}</p>}
          {notice === "unavailable" && <p className="text-amber-700 dark:text-amber-400">{t.rankingUnavailable}</p>}
          {notStated > 0 && <p>{t.conditionNotStatedCount(notStated)}</p>}
          {hidden > 0 && (
            <p className="text-amber-700 dark:text-amber-400" data-testid="hidden-unstated">
              {t.hiddenUnstated(hidden)}{" "}
              <button type="button" className="font-medium underline" onClick={() => submit(undefined, true)}>
                {t.includeThem}
              </button>
            </p>
          )}
        </div>
      )}
      {failed && (
        <p role="alert" className="mt-3 rounded-tile bg-rose-500/10 px-3 py-2 text-sm text-danger" data-testid="browse-error">
          {t.browseFailed}{" "}
          <button type="button" className="font-medium underline" onClick={() => run({ ...applied, offset: 0 }, false)}>
            {t.retry}
          </button>
        </p>
      )}
      {loading && cards.length === 0 && !failed && (
        <div className="mt-3 flex flex-col gap-3" aria-label={t.loading}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[184px] animate-pulse rounded-card bg-section shadow-card" style={{ animationDelay: `${i * 150}ms` }} />
          ))}
        </div>
      )}
      <div className={`mt-3 flex flex-col gap-3 transition-opacity duration-200 ${loading && cards.length > 0 ? "opacity-60" : ""}`}>
        {cards.map((card) => (
          <ListingCardView key={card.id} card={card} t={t} onDetails={onDetails} onOpenPost={onOpenPost} />
        ))}
      </div>
      {!loading && !failed && result && cards.length === 0 && (
        <p className="mt-6 px-4 text-center text-sm text-hint" data-testid="no-results">
          {t.noResults}
        </p>
      )}
      {result && cards.length < result.total && (
        <button
          type="button"
          disabled={loading}
          onClick={() => run({ ...applied, offset: cards.length }, true)}
          className="mt-4 h-11 w-full rounded-full border border-line bg-section text-[14px] font-medium shadow-pill disabled:opacity-50"
          data-testid="show-more"
        >
          {loading ? t.loading : t.showMore}
        </button>
      )}
    </div>
  );
}
