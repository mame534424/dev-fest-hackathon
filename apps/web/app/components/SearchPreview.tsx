"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  describeAge,
  describeCondition,
  formatPrice,
  isSafeLink,
  type ListingCard,
  rankingNoteText,
  searchListings,
  SearchError,
  type SearchInput,
  type SearchResponse,
  specLine,
} from "@/lib/listings";
import { getWebApp } from "@/lib/telegram";

// TEMPORARY. A bare-bones view of the search so it can be tried inside the Mini App before the real
// chat and Browse screens exist (Task 10 replaces this file).

const PAGE = 10;
const BADGE: Record<ListingCard["freshness"]["label"], string> = {
  recent: "bg-green-100 text-green-800",
  confirm_price: "bg-amber-100 text-amber-800",
  possibly_outdated: "bg-red-100 text-red-800",
  unknown: "bg-neutral-200 text-neutral-700",
};

export function SearchPreview() {
  const [form, setForm] = useState({ q: "", category: "", budgetMax: "", minRamGb: "" });
  const [applied, setApplied] = useState<SearchInput>({});
  const [includeUnstated, setIncludeUnstated] = useState(false);
  const [cards, setCards] = useState<ListingCard[]>([]);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<SearchError | null>(null);
  const [loading, setLoading] = useState(true);
  const controller = useRef<AbortController | null>(null);

  const show = useCallback((result: SearchResponse, append: boolean) => {
    setResponse(result);
    setCards((prev) => (append ? [...prev, ...result.listings] : result.listings));
  }, []);

  const fail = useCallback((err: unknown, append: boolean) => {
    if ((err as Error).name === "AbortError") return;
    setError(err instanceof SearchError ? err : new SearchError("server", "The search failed. Try again."));
    if (!append) {
      setCards([]);
      setResponse(null);
    }
  }, []);

  // Runs a search the person asked for (button presses).
  const run = useCallback(
    async (input: SearchInput, append: boolean) => {
      controller.current?.abort();
      const ctl = new AbortController();
      controller.current = ctl;
      setLoading(true);
      setError(null);
      try {
        show(await searchListings({ ...input, limit: PAGE }, ctl.signal), append);
      } catch (err) {
        fail(err, append);
      } finally {
        if (controller.current === ctl) setLoading(false);
      }
    },
    [show, fail],
  );

  // The first page, without a question, when the screen opens. State is set only after the answer arrives.
  useEffect(() => {
    const ctl = new AbortController();
    controller.current = ctl;
    searchListings({ limit: PAGE }, ctl.signal)
      .then((result) => show(result, false))
      .catch((err) => fail(err, false))
      .finally(() => {
        if (controller.current === ctl) setLoading(false);
      });
    return () => ctl.abort();
  }, [show, fail]);

  const submit = (event?: FormEvent, include = includeUnstated) => {
    event?.preventDefault();
    const input: SearchInput = { ...form, includeUnstatedSpecs: include, offset: 0 };
    setApplied(input);
    void run(input, false);
  };

  const openLink = (url: string) => {
    const webApp = getWebApp();
    if (webApp) webApp.openLink(url);
    else window.open(url, "_blank", "noopener,noreferrer");
  };

  const hidden = response?.meta.hiddenBySpecUnknown ?? 0;

  return (
    <section className="mt-6 flex flex-col gap-4" data-testid="search-preview">
      <div>
        <h2 className="text-lg font-semibold">Search preview</h2>
        <p className="text-xs text-neutral-500">Temporary view of the search. The chat and Browse screens replace it.</p>
      </div>

      <form onSubmit={(e) => submit(e)} className="flex flex-col gap-2">
        <input
          value={form.q}
          onChange={(e) => setForm({ ...form, q: e.target.value })}
          placeholder="Ask, e.g. laptop for graphic design"
          maxLength={300}
          aria-label="Your question"
          className="rounded border border-neutral-300 px-3 py-2 text-sm"
        />
        <div className="grid grid-cols-3 gap-2">
          <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} aria-label="Category" className="rounded border border-neutral-300 px-2 py-2 text-sm">
            <option value="">Any category</option>
            <option value="laptop">Laptop</option>
            <option value="phone">Phone</option>
            <option value="tv">TV</option>
          </select>
          <input
            value={form.budgetMax}
            onChange={(e) => setForm({ ...form, budgetMax: e.target.value.replace(/\D/g, "") })}
            placeholder="Max ETB"
            inputMode="numeric"
            aria-label="Maximum price in birr"
            className="rounded border border-neutral-300 px-2 py-2 text-sm"
          />
          <select value={form.minRamGb} onChange={(e) => setForm({ ...form, minRamGb: e.target.value })} aria-label="Minimum RAM" className="rounded border border-neutral-300 px-2 py-2 text-sm">
            <option value="">Any RAM</option>
            <option value="8">8 GB+</option>
            <option value="16">16 GB+</option>
            <option value="32">32 GB+</option>
          </select>
        </div>
        <button type="submit" disabled={loading} className="rounded bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
          {loading ? "Searching…" : "Search"}
        </button>
      </form>

      {error && (
        <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-800">
          {error.message}
          {error.retryAfterSec ? ` (${error.retryAfterSec} s)` : ""}
        </p>
      )}

      {response && (
        <div className="flex flex-col gap-1 text-xs text-neutral-600" data-testid="search-summary">
          <p>
            Showing {cards.length} of {response.total} matching ·{" "}
            {response.meta.ranking === "semantic" ? "ordered by match to your question and freshness" : "newest posts first"}
          </p>
          {response.meta.rankingNote && <p className="text-amber-700">{rankingNoteText(response.meta.rankingNote)}</p>}
          {response.meta.conditionNotStated !== null && response.meta.conditionNotStated > 0 && (
            <p>{response.meta.conditionNotStated} of the matching listings do not state a condition.</p>
          )}
          {hidden > 0 && (
            <p className="text-amber-700">
              {hidden} more listing{hidden === 1 ? "" : "s"} fit your other choices but do not state their RAM.{" "}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setIncludeUnstated(true);
                  submit(undefined, true);
                }}
              >
                Include them
              </button>
            </p>
          )}
        </div>
      )}

      <ul className="flex flex-col gap-3">
        {cards.map((card) => (
          <li key={card.id} className="rounded-lg border border-neutral-200 p-3" data-testid="listing-card">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-semibold">{card.title}</h3>
              <span className={`shrink-0 rounded px-2 py-0.5 text-[11px] ${BADGE[card.freshness.label]}`}>{describeAge(card)}</span>
            </div>
            <p className="mt-1 text-base font-semibold">{formatPrice(card)}</p>
            <p className="text-xs text-neutral-600">{specLine(card.specs) || "Specs not stated"}</p>
            <p className="text-xs text-neutral-600">
              {describeCondition(card.condition)}
              {card.location ? ` · ${card.location}` : ""}
              {card.warranty ? ` · Warranty: ${card.warranty}` : ""}
              {card.store ? ` · ${card.store.name}` : ""}
            </p>
            {card.similarity !== null && <p className="text-[11px] text-neutral-500">Match to your question: {Math.round(card.similarity * 100)}%</p>}
            {isSafeLink(card.url) && (
              <button type="button" onClick={() => openLink(card.url)} className="mt-2 text-xs text-blue-700 underline">
                Open the original post
              </button>
            )}
          </li>
        ))}
      </ul>

      {!loading && !error && response && cards.length === 0 && (
        <p className="text-sm text-neutral-600" data-testid="no-results">
          Nothing matches these choices. Nothing was loosened for you: try a higher budget or fewer filters.
        </p>
      )}

      {response && cards.length < response.total && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void run({ ...applied, offset: cards.length }, true)}
          className="rounded border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50"
        >
          {loading ? "Loading…" : "Show more"}
        </button>
      )}
    </section>
  );
}
