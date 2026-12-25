import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ListingCardView } from "../app/components/ListingCardView";
import type { HistoryConversation } from "./history";
import { whenText } from "./history";
import { STRINGS } from "./i18n";
import { fullCard } from "./testCards";
import { EMPTY_THREAD, loadThread, saveThread, threadFromHistory } from "./thread";

const conversation: HistoryConversation = {
  id: 42,
  createdAt: "2026-12-25T08:00:00.000Z",
  updatedAt: "2026-12-25T08:05:00.000Z",
  messages: [
    { id: 1, role: "user", text: "laptop under 60k", cards: [], createdAt: "2026-12-25T08:00:00.000Z" },
    { id: 2, role: "assistant", text: "Two options.", cards: [{ ...fullCard(), reason: "16 GB RAM", available: false }], createdAt: "2026-12-25T08:00:05.000Z" },
  ],
};

describe("threadFromHistory", () => {
  it("turns a saved conversation into a thread that continues it", () => {
    const thread = threadFromHistory(conversation);
    expect(thread.conversationId).toBe(42);
    expect(thread.fromHistory).toBe(true);
    expect(thread.messages).toEqual([
      { id: "h1", role: "user", text: "laptop under 60k", status: "sent" },
      { id: "h2", role: "assistant", text: "Two options.", cards: [expect.objectContaining({ id: 316, reason: "16 GB RAM", available: false })], suggestBrowse: false },
    ]);
  });
});

describe("loadThread / saveThread", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };

  it("round-trips a thread, including that it came from History", () => {
    const storage = memory();
    saveThread(storage, threadFromHistory(conversation));
    expect(loadThread(storage)).toEqual(threadFromHistory(conversation));
  });

  it("marks a message that was still being sent as failed, so it can be retried", () => {
    const storage = memory();
    saveThread(storage, { conversationId: 7, messages: [{ id: "a", role: "user", text: "hi", status: "sending" }] });
    expect(loadThread(storage).messages[0]).toMatchObject({ status: "failed" });
  });

  it("starts empty on missing, broken or blocked storage", () => {
    expect(loadThread(memory())).toEqual(EMPTY_THREAD);
    expect(loadThread({ getItem: () => "{not json" })).toEqual(EMPTY_THREAD);
    expect(loadThread({ getItem: () => '{"messages": 5}' })).toEqual(EMPTY_THREAD);
    expect(loadThread({ getItem: () => { throw new Error("blocked"); } })).toEqual(EMPTY_THREAD);
    expect(loadThread(undefined)).toEqual(EMPTY_THREAD);
    expect(() => saveThread({ setItem: () => { throw new Error("full"); } }, EMPTY_THREAD)).not.toThrow();
  });
});

describe("whenText", () => {
  const now = new Date(2026, 11, 25, 15, 0); // local time
  const labels = { today: "Today", yesterday: "Yesterday" };
  it("says today with the time, yesterday, or the date", () => {
    expect(whenText(new Date(2026, 11, 25, 9, 7).toISOString(), now, labels, "en")).toBe("Today 09:07");
    expect(whenText(new Date(2026, 11, 24, 22, 0).toISOString(), now, labels, "en")).toBe("Yesterday");
    expect(whenText(new Date(2026, 11, 20, 10, 0).toISOString(), now, labels, "en")).toBe("Dec 20");
    expect(whenText(new Date(2025, 5, 1, 10, 0).toISOString(), now, labels, "en")).toBe("Jun 1, 2025");
    expect(whenText("nonsense", now, labels, "en")).toBe("");
  });
});

describe("a card whose listing is no longer available", () => {
  const html = (available?: boolean) =>
    renderToStaticMarkup(<ListingCardView card={fullCard()} reason="r" available={available} t={STRINGS.en} onDetails={() => {}} onOpenPost={() => {}} />);
  it("is marked and dimmed; a normal card is not", () => {
    expect(html(false)).toContain("No longer available");
    expect(html(false)).toContain("opacity-60");
    expect(html(true)).not.toContain("No longer available");
    expect(html(undefined)).not.toContain("No longer available");
  });
});
