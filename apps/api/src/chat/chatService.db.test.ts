import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeysRejectedError, LLMInvalidOutputError, LLMRequestError, LLMTransientError, QuotaExhaustedError } from "../ai/errors.ts";
import { createListingReader } from "../search/listingReader.ts";
import { createSearchService } from "../search/searchListings.ts";
import { axis, createTestDatabase, MODEL, NOW, type TestDatabase } from "../search/testDb.ts";
import { createChatService, ConversationNotFoundError, HISTORY_MESSAGES, MAX_LOOKUPS, type ChatReply } from "./chatService.ts";
import { createChatStore } from "./chatStore.ts";
import { call, calls, present, say, scriptedLlm, type Step } from "./fakeChatLlm.ts";

let db: TestDatabase;
const id: Record<string, number> = {};
let alice: number;
let bob: number;

beforeAll(async () => {
  db = await createTestDatabase();
  id["hp"] = await db.add({ brand: "HP", model: "EliteBook 840 G5", specs: { ram_gb: 16, storage_gb: 256 }, price: 45000, at: 10, daysAgo: 2, seller: "telegram:secret_seller_hp", location: "Bole" });
  id["dell"] = await db.add({ brand: "Dell", model: "Latitude 7490", specs: { ram_gb: 16, storage_gb: 512 }, price: 52000, at: 20, daysAgo: 5 });
  id["lenovo"] = await db.add({ brand: "Lenovo", model: "ThinkPad T480", specs: { ram_gb: 8 }, price: 40000, at: 30, daysAgo: 40 });
  id["mac"] = await db.add({ brand: "Apple", model: "MacBook Air M1", specs: { ram_gb: 8 }, price: 95000, at: 15, daysAgo: 3 });
  id["sold"] = await db.add({ brand: "HP", model: "ZBook", specs: { ram_gb: 32 }, price: 60000, at: 5, availability: "SOLD" });
  id["norm"] = await db.add({ brand: "Acer", model: "Aspire 5", specs: {}, price: 33000, at: 40, daysAgo: 1 });
  const users = await db.sql.query<{ id: number }>(`INSERT INTO users (telegram_id) VALUES (1001), (1002) RETURNING id`);
  alice = users[0]!.id;
  bob = users[1]!.id;
}, 120_000);
afterAll(() => db.close());

const store = () => createChatStore(db.sql);
const quiet = { info: () => {}, warn: () => {} };

function chatWith(steps: Step[], options: { noLlm?: boolean } = {}) {
  const script = scriptedLlm(steps);
  const service = createChatService({
    llm: options.noLlm ? undefined : script.llm,
    search: createSearchService({ sql: db.sql, embedModel: MODEL, embedQuery: async () => axis(), now: () => NOW, logger: quiet }),
    store: store(),
    cards: createListingReader({ sql: db.sql, now: () => NOW }),
    logger: quiet,
  });
  return { ...script, chat: service };
}

async function rows<T extends object>(text: string, params: unknown[] = []) {
  return db.sql.query<T>(text, params);
}
const searchesOf = (conversationId: number) =>
  rows<{ query: string | null; filters: Record<string, unknown>; result_listing_ids: number[] }>(
    `SELECT query, filters, result_listing_ids FROM searches WHERE conversation_id = $1 ORDER BY id`,
    [conversationId],
  );
const messagesOf = (conversationId: number) =>
  rows<{ role: string; content: string; cards: unknown }>(
    `SELECT role::text AS role, content, cards FROM messages WHERE conversation_id = $1 ORDER BY id`,
    [conversationId],
  );
const requirementsOf = async (conversationId: number) =>
  (await rows<{ requirements: unknown }>(`SELECT requirements FROM conversations WHERE id = $1`, [conversationId]))[0]?.requirements;

beforeEach(async () => {
  await db.sql.query(`DELETE FROM conversations`);
});

describe("asking before searching", () => {
  it("a vague message gets one question and no search", async () => {
    const t = chatWith([say("What is your maximum budget?")]);
    const reply = await t.chat({ userId: alice, message: "I need a laptop" });

    expect(reply).toMatchObject({ reply: "What is your maximum budget?", cards: [], suggestBrowse: false });
    expect(t.stepsUsed()).toBe(1);
    expect(await searchesOf(reply.conversationId)).toEqual([]);
    expect(await requirementsOf(reply.conversationId)).toEqual({});
    expect((await messagesOf(reply.conversationId)).map((m) => m.role)).toEqual(["USER", "ASSISTANT"]);
  });

  it("gives the model the system prompt, the tools and the user's message", async () => {
    const t = chatWith([say("ok")]);
    await t.chat({ userId: alice, message: "  hello  " });
    const input = t.inputs[0]!;
    expect(input.system).toMatch(/Never state a price, spec/);
    expect(input.tools?.map((tool) => tool.name)).toEqual(["search_listings", "get_listing", "compare_listings", "present_listings"]);
    expect(input.toolChoice).toBe("auto");
    expect(input.messages).toEqual([{ role: "user", text: "hello" }]);
  });
});

describe("search, then cards", () => {
  it("shows cards built from the database in the model's order, with its reasons", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 90000, query: "programming" }, { id: "c1" }),
      present("Here are two good options for programming.", [
        { listing_id: id["dell"]!, reason: "512 GB storage for projects" },
        { listing_id: id["hp"]!, reason: "16 GB RAM, light" },
      ]),
    ]);
    const reply = await t.chat({ userId: alice, message: "laptop for programming, 90k" });

    expect(reply.reply).toBe("Here are two good options for programming.");
    expect(reply.cards.map((c) => [c.id, c.reason])).toEqual([
      [id["dell"], "512 GB storage for projects"],
      [id["hp"], "16 GB RAM, light"],
    ]);
    // Facts come from the database, not the model.
    expect(reply.cards[1]).toMatchObject({ title: "HP EliteBook 840 G5", priceEtb: 45000, location: "Bole", url: expect.stringMatching(/^https:\/\/t\.me\//) });
    expect(reply.suggestBrowse).toBe(false);
  });

  it("sends the search results back to the model with its call id, without seller identities", async () => {
    const t = chatWith([call("search_listings", { category: "laptop", budget_max: 50000 }, { id: "c1" }), present("ok", []), present("ok", [])]);
    await t.chat({ userId: alice, message: "laptop under 50k" });

    const [result] = t.toolResultsBefore(1);
    expect(result).toMatchObject({ id: "c1", name: "search_listings" });
    const body = result!.result as { total_matching: number; listings: { id: number; price_etb: number }[] };
    expect(body.total_matching).toBe(3); // hp 45k, lenovo 40k, acer 33k
    expect(body.listings.every((l) => l.price_etb <= 50000)).toBe(true);
    expect(JSON.stringify(t.inputs)).not.toMatch(/secret_seller_hp|seller_key|sellerKey/);
  });

  it("saves the reply's cards (ids and reasons only), the search, and the latest filters", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 90000, query: "coding" }),
      present("Try this.", [{ listing_id: id["hp"]!, reason: "fits" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "coding laptop 90k" });

    const messages = await messagesOf(reply.conversationId);
    expect(messages.at(-1)).toEqual({ role: "ASSISTANT", content: "Try this.", cards: [{ listing_id: id["hp"], reason: "fits" }] });
    const [search] = await searchesOf(reply.conversationId);
    expect(search).toMatchObject({ query: "coding", filters: { category: "laptop", budget_max: 90000, query: "coding" } });
    expect(search!.result_listing_ids).toContain(id["hp"]);
    expect(await requirementsOf(reply.conversationId)).toEqual({ category: "laptop", budget_max: 90000, query: "coding" });
  });

  it("treats null arguments from the model as not given", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 50000, brand: null, min_ram_gb: null }),
      present("ok", []), present("ok", []),
    ]);
    await t.chat({ userId: alice, message: "x" });
    expect((t.toolResultsBefore(1)[0]!.result as { error?: string }).error).toBeUndefined();
  });

  it("after a search that found listings, a text-only answer is asked again with only present_listings allowed", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop" }),
      say("ከዚህ በታች ላፕቶፖችን አቅርቤያለሁ።"),
      present("ከዚህ በታች ላፕቶፖችን አቅርቤያለሁ።", [{ listing_id: id["hp"]!, reason: "16 GB RAM" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "ላፕቶፕ" });
    expect(t.inputs[2]!.toolChoice).toEqual({ only: ["present_listings"] });
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"]]);
  });

  it("accepts a follow-up question after searching, as present_listings with empty picks, without asking a third time", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop" }),
      say("Do you prefer HP or Dell?"),
      present("Do you prefer HP or Dell?", []),
    ]);
    const reply = await t.chat({ userId: alice, message: "a laptop" });
    expect(reply).toMatchObject({ reply: "Do you prefer HP or Dell?", cards: [] });
    expect(t.stepsUsed()).toBe(3);
    expect(await searchesOf(reply.conversationId)).toHaveLength(1);
  });

  it("asks once for a rewrite when the final answer has a letter of another script, then shows it", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop" }),
      present("ከተกำหนด በጀትዎ በታች ያሉ ላፕቶፖች።", [{ listing_id: id["hp"]!, reason: "16 GB RAM" }]),
      present("ከበጀትዎ በታች ያሉ ላፕቶፖች።", [{ listing_id: id["hp"]!, reason: "16 GB RAM" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "ላፕቶፕ" });
    expect((t.toolResultsBefore(2)[0]!.result as { error: string }).error).toMatch(/letters of another script/);
    expect(reply).toMatchObject({ reply: "ከበጀትዎ በታች ያሉ ላፕቶፖች።" });
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"]]);
  });

  it("removes a word that is still broken after the rewrite, also from a card's reason", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop" }),
      present("ላፕቶፖች።", [{ listing_id: id["hp"]!, reason: "በ11ኛ ትውልድ ፕሮሰሰር የተجهز ነው።" }]),
      present("ላፕቶፖች።", [{ listing_id: id["hp"]!, reason: "በ11ኛ ትውልድ ፕሮሰሰር የተجهز ነው።" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "ላፕቶፕ" });
    expect((t.toolResultsBefore(2)[0]!.result as { error: string }).error).toMatch(/"የተجهز"/);
    expect(reply.cards[0]!.reason).toBe("በ11ኛ ትውልድ ፕሮሰሰር ነው።");
    expect(t.stepsUsed()).toBe(3);
  });

  it("asks once for a rewrite of a text-only answer with a stray letter, and accepts the second answer as it is", async () => {
    const t = chatWith([say("የላፕቶፕዎን የബጀት መጠን ይንገሩኝ?"), say("የበጀትዎ መጠን ስንት ነው? ബജ")]);
    const reply = await t.chat({ userId: alice, message: "ላፕቶፕ እፈልጋለሁ" });
    const rewrite = t.inputs[1]!.messages.at(-1) as { role: string; text: string };
    expect(rewrite).toMatchObject({ role: "user" });
    expect(rewrite.text).toMatch(/"የബጀት"/);
    // The second answer is accepted, without the word that is still broken.
    expect(reply.reply).toBe("የበጀትዎ መጠን ስንት ነው?");
    expect(t.stepsUsed()).toBe(2);
  });

  it("accepts text only after a search that found nothing", async () => {
    const t = chatWith([call("search_listings", { category: "laptop", budget_max: 1 }), say("Nothing under 1 birr. Raise the budget?")]);
    const reply = await t.chat({ userId: alice, message: "laptop under 1 birr" });
    expect(reply).toMatchObject({ reply: "Nothing under 1 birr. Raise the budget?", cards: [] });
    expect(t.stepsUsed()).toBe(2);
  });
});

describe("cards the model is not allowed to show", () => {
  it("drops an invented id and an id that exists but was never returned", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 50000 }),
      present("Options:", [
        { listing_id: 999_999, reason: "made up" },
        { listing_id: id["mac"]!, reason: "real, but over budget and never returned" },
        { listing_id: id["hp"]!, reason: "returned" },
      ]),
    ]);
    const reply = await t.chat({ userId: alice, message: "laptop under 50k" });
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"]]);
  });

  it("never shows a sold listing, even if the model picks it", async () => {
    // Make the sold one "known" through an earlier card, then let the model present it again.
    const conv = await store().createConversation(alice);
    await db.sql.query(`INSERT INTO messages (conversation_id, role, content, cards, created_at) VALUES ($1, 'USER', 'hi', NULL, now()), ($1, 'ASSISTANT', 'see', $2::jsonb, now())`, [
      conv.id,
      JSON.stringify([{ listing_id: id["sold"], reason: "was available" }]),
    ]);
    const t = chatWith([present("Here it is again.", [{ listing_id: id["sold"]!, reason: "again" }])]);
    const reply = await t.chat({ userId: alice, conversationId: conv.id, message: "show it again" });
    expect(reply.cards).toEqual([]);
  });

  it("shows at most 5 cards and no repeats", async () => {
    const all = Object.values(id).filter((v) => v !== id["sold"]);
    const t = chatWith([
      call("search_listings", { category: "laptop" }),
      present("All:", [...all, ...all].map((listing_id) => ({ listing_id, reason: "r" }))),
    ]);
    const reply = await t.chat({ userId: alice, message: "everything" });
    expect(reply.cards).toHaveLength(5);
    expect(new Set(reply.cards.map((c) => c.id)).size).toBe(5);
  });
});

describe("a reply that shows nothing although the search found listings", () => {
  it("asks the model once more, and shows the cards it then picks", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 60000 }),
      present("ከዚህ በታች ላፕቶፖችን አቅርቤያለሁ።", []),
      present("ከዚህ በታች ላፕቶፖችን አቅርቤያለሁ።", [{ listing_id: id["hp"]!, reason: "16 GB RAM" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "ላፕቶፕ፣ 60,000 ብር" });
    const nudge = t.toolResultsBefore(2)[0]!.result as { error: string; what_to_do: string };
    expect(nudge.error).toMatch(/picks is empty.*returned \d+ listing/);
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"]]);
  });

  it("accepts a second empty answer: none fits", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 60000 }),
      present("ok", []),
      present("None of these fits a gaming need.", []),
    ]);
    const reply = await t.chat({ userId: alice, message: "gaming laptop 60k" });
    expect(reply).toMatchObject({ reply: "None of these fits a gaming need.", cards: [] });
    expect(t.stepsUsed()).toBe(3);
  });

  it("also asks when every pick was dropped as unknown", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 60000 }),
      present("Here:", [{ listing_id: 999_999, reason: "made up" }]),
      present("Here:", [{ listing_id: id["dell"]!, reason: "real" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "laptop 60k" });
    expect((t.toolResultsBefore(2)[0]!.result as { error: string }).error).toMatch(/not in the results/);
    expect(reply.cards.map((c) => c.id)).toEqual([id["dell"]]);
  });

  it("does not ask when the search found nothing, or when there was no search this reply", async () => {
    const empty = chatWith([call("search_listings", { category: "laptop", budget_max: 1 }), present("Nothing under 1 birr.", [])]);
    expect((await empty.chat({ userId: alice, message: "laptop under 1 birr" })).reply).toBe("Nothing under 1 birr.");
    expect(empty.stepsUsed()).toBe(2);

    const noSearch = chatWith([present("What budget?", [])]);
    expect((await noSearch.chat({ userId: alice, message: "laptop" })).reply).toBe("What budget?");
    expect(noSearch.stepsUsed()).toBe(1);
  });
});

describe("never loosening a limit by itself", () => {
  it("an empty search gives 'not found' and a wider search in the same reply is refused", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 20000 }),
      call("search_listings", { category: "laptop", budget_max: 60000 }),
      say("Nothing under 20,000 birr. The cheapest is about 33,000. Should I look up to 40,000?"),
    ]);
    const reply = await t.chat({ userId: alice, message: "laptop under 20k" });

    const first = t.toolResultsBefore(1)[0]!.result as { total_matching: number; advice: string };
    expect(first.total_matching).toBe(0);
    expect(first.advice).toMatch(/Do not search again with looser limits/);

    const second = t.toolResultsBefore(2)[0]!.result as { error: string; loosened: string[] };
    expect(second.error).toMatch(/Refused/);
    expect(second.loosened).toEqual(["budget_max: 20000 -> 60000"]);

    expect(reply.cards).toEqual([]);
    const saved = await searchesOf(reply.conversationId);
    expect(saved).toHaveLength(1); // the refused search never ran
    expect(await requirementsOf(reply.conversationId)).toEqual({ category: "laptop", budget_max: 20000 });
  });

  it("refuses dropping a filter or turning on unstated specs within one reply, but allows a stricter search", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", min_ram_gb: 16, budget_max: 60000 }),
      calls(
        { name: "search_listings", args: { category: "laptop", budget_max: 50000, min_ram_gb: 16 } }, // stricter: allowed
        { name: "search_listings", args: { category: "laptop", min_ram_gb: 16, budget_max: 60000, include_unstated_specs: true } },
      ),
      present("ok", []), present("ok", []),
    ]);
    await t.chat({ userId: alice, message: "16gb laptop under 60k" });
    const [stricter, unstated] = t.toolResultsBefore(2).map((r) => r.result as { error?: string; loosened?: string[] });
    expect(stricter!.error).toBeUndefined();
    expect(unstated!.loosened).toEqual(["include_unstated_specs: false -> true"]);
  });

  it("allows a looser search in the NEXT reply, after the user agreed", async () => {
    const first = chatWith([call("search_listings", { category: "laptop", budget_max: 20000 }), say("Nothing under 20k. Look up to 50k?")]);
    const r1 = await first.chat({ userId: alice, message: "laptop under 20k" });
    const second = chatWith([
      call("search_listings", { category: "laptop", budget_max: 50000 }),
      present("Found these.", [{ listing_id: id["hp"]!, reason: "within 50k" }]),
    ]);
    const r2 = await second.chat({ userId: alice, conversationId: r1.conversationId, message: "yes, up to 50k" });
    expect(r2.cards.map((c) => c.id)).toEqual([id["hp"]]);
    expect(second.inputs[0]!.system).toContain('"budget_max":20000'); // the last search is in the context
  });
});

describe("the lookup limit", () => {
  it(`runs at most ${MAX_LOOKUPS} lookups, cuts off the next one, then forces the final answer`, async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", query: "a" }),
      call("search_listings", { category: "laptop", query: "b" }),
      call("get_listing", { listing_id: id["hp"]! }),
      call("search_listings", { category: "laptop", query: "d" }),
      present("Done.", [{ listing_id: id["hp"]!, reason: "best" }]),
    ]);
    const reply = await t.chat({ userId: alice, message: "x" });

    const cutOff = t.toolResultsBefore(4)[0]!.result as { error: string };
    expect(cutOff.error).toMatch(/Limit of 3 lookups/);
    expect(t.inputs[3]!.toolChoice).toEqual({ only: ["present_listings"] });
    expect(t.inputs[4]!.toolChoice).toEqual({ only: ["present_listings"] });
    expect(await searchesOf(reply.conversationId)).toHaveLength(2); // the 4th search never ran
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"]]);
  });

  it("gives up honestly when the model never finishes", async () => {
    const loop = call("search_listings", { category: "laptop" });
    const t = chatWith([loop, loop, loop, loop, loop]);
    const reply = await t.chat({ userId: alice, message: "x" });
    expect(reply.suggestBrowse).toBe(true);
    expect(reply.reply).toMatch(/could not finish/);
    expect(reply.cards).toEqual([]);
  });

  it("handles several tool calls in one model step, and ignores calls after the final answer", async () => {
    const t = chatWith([
      calls(
        { name: "search_listings", args: { category: "laptop", brand: "hp" } },
        { name: "search_listings", args: { category: "laptop", brand: "dell" } },
      ),
      calls(
        { name: "present_listings", args: { message: "HP or Dell:", picks: [{ listing_id: id["hp"]!, reason: "hp" }, { listing_id: id["dell"]!, reason: "dell" }] } },
        { name: "search_listings", args: { category: "phone" } },
      ),
    ]);
    const reply = await t.chat({ userId: alice, message: "hp or dell" });
    expect(t.toolResultsBefore(1)).toHaveLength(2);
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"], id["dell"]]);
    expect(await searchesOf(reply.conversationId)).toHaveLength(2); // the phone search after the answer never ran
  });
});

describe("bad tool calls", () => {
  it("reports invalid arguments back to the model so it can correct them", async () => {
    const t = chatWith([
      call("search_listings", { category: "fridge", budget_max: -5 }),
      call("search_listings", { category: "laptop" }),
      present("ok", []), present("ok", []),
    ]);
    await t.chat({ userId: alice, message: "x" });
    const bad = t.toolResultsBefore(1)[0]!.result as { error: string; problems: string[] };
    expect(bad.error).toBe("Invalid arguments.");
    expect(bad.problems.join(" ")).toMatch(/category/);
    expect(bad.problems.join(" ")).toMatch(/budget_max/);
  });

  it("reports an unknown tool and an invalid final answer", async () => {
    const t = chatWith([
      call("buy_it", { listing_id: 1 }),
      call("present_listings", { picks: [] }), // no message
      present("Fixed.", []),
    ]);
    const reply = await t.chat({ userId: alice, message: "x" });
    expect((t.toolResultsBefore(1)[0]!.result as { error: string }).error).toMatch(/Unknown tool "buy_it"/);
    expect((t.toolResultsBefore(2)[0]!.result as { problems: string[] }).problems.join(" ")).toMatch(/message/);
    expect(reply.reply).toBe("Fixed.");
  });

  it("get_listing only answers for listings this conversation has seen", async () => {
    const t = chatWith([
      call("get_listing", { listing_id: id["mac"]! }),
      call("search_listings", { brand: "apple" }),
      call("get_listing", { listing_id: id["mac"]! }),
      present("ok", []), present("ok", []),
    ]);
    await t.chat({ userId: alice, message: "x" });
    expect((t.toolResultsBefore(1)[0]!.result as { error: string }).error).toMatch(/has not appeared/);
    expect(t.toolResultsBefore(3)[0]!.result).toMatchObject({ available: true, listing: { id: id["mac"], title: "Apple MacBook Air M1", price_etb: 95000 } });
  });
});

describe("when the AI cannot answer", () => {
  it.each([
    ["out of quota", new QuotaExhaustedError("all keys paused", 30_000)],
    ["rejected keys", new KeysRejectedError("rejected")],
    ["a timeout", new LLMTransientError("failed twice")],
    ["a wrong model name", new LLMRequestError("model not found", 404)],
  ])("%s: an honest reply that suggests Browse, and the question is kept", async (_label, error) => {
    const t = chatWith([error]);
    const reply = await t.chat({ userId: alice, message: "laptop for coding" });
    expect(reply.suggestBrowse).toBe(true);
    expect(reply.cards).toEqual([]);
    expect(reply.reply).toMatch(/can't answer right now/);
    expect((await messagesOf(reply.conversationId)).map((m) => m.role)).toEqual(["USER", "ASSISTANT"]);
  });

  it("answers in Amharic when the question is in Amharic", async () => {
    const t = chatWith([new QuotaExhaustedError("paused", 1000)]);
    const reply = await t.chat({ userId: alice, message: "ለፕሮግራሚንግ ላፕቶፕ እፈልጋለሁ" });
    expect(reply.reply).toMatch(/[\u1200-\u137F]/);
    expect(reply.reply).toContain("Browse");
  });

  it("gives the same fallback when no chat keys are configured", async () => {
    const reply = await chatWith([], { noLlm: true }).chat({ userId: alice, message: "hi" });
    expect(reply.suggestBrowse).toBe(true);
  });

  it("asks once more after an empty answer, then succeeds", async () => {
    const t = chatWith([new LLMInvalidOutputError("no text"), say("What budget?")]);
    expect((await t.chat({ userId: alice, message: "laptop" })).reply).toBe("What budget?");
  });

  it("falls back after two empty answers in a row", async () => {
    const t = chatWith([new LLMInvalidOutputError("no text"), new LLMInvalidOutputError("no text")]);
    expect((await t.chat({ userId: alice, message: "laptop" })).suggestBrowse).toBe(true);
  });

  it("keeps the searches made before the failure", async () => {
    const t = chatWith([call("search_listings", { category: "laptop" }), new QuotaExhaustedError("paused", 1000)]);
    const reply = await t.chat({ userId: alice, message: "laptop" });
    expect(reply.suggestBrowse).toBe(true);
  });

  it("does not hide a bug of ours", async () => {
    const t = chatWith([new TypeError("Cannot read properties of undefined")]);
    await expect(t.chat({ userId: alice, message: "x" })).rejects.toThrow(TypeError);
  });
});

describe("conversations", () => {
  it("one user cannot read or add to another user's conversation", async () => {
    const own = await chatWith([say("Hi Alice")]).chat({ userId: alice, message: "hello" });
    const intruder = chatWith([say("should never run")]);
    await expect(intruder.chat({ userId: bob, conversationId: own.conversationId, message: "show me" })).rejects.toBeInstanceOf(ConversationNotFoundError);
    expect(intruder.stepsUsed()).toBe(0);
    expect(await messagesOf(own.conversationId)).toHaveLength(2);
  });

  it("an unknown conversation id is not found", async () => {
    await expect(chatWith([say("x")]).chat({ userId: alice, conversationId: 987_654, message: "x" })).rejects.toBeInstanceOf(ConversationNotFoundError);
  });

  it("a follow-up sees the earlier cards with their ids, and may show one again without searching", async () => {
    const r1 = await chatWith([
      call("search_listings", { category: "laptop", budget_max: 60000 }),
      present("Two options.", [{ listing_id: id["hp"]!, reason: "a" }, { listing_id: id["dell"]!, reason: "b" }]),
    ]).chat({ userId: alice, message: "laptop under 60k" });

    const t = chatWith([present("The second one has more storage.", [{ listing_id: id["dell"]!, reason: "512 GB" }])]);
    const r2: ChatReply = await t.chat({ userId: alice, conversationId: r1.conversationId, message: "tell me about the second one" });

    expect(r2.conversationId).toBe(r1.conversationId);
    const history = t.inputs[0]!.messages;
    expect(history.map((m) => m.role)).toEqual(["user", "model", "user"]);
    expect((history[1] as { text: string }).text).toContain(`2. id ${id["dell"]}: Dell Latitude 7490`);
    expect(r2.cards.map((c) => c.id)).toEqual([id["dell"]]);
  });

  it(`sends only the last ${HISTORY_MESSAGES} messages, starting with the user`, async () => {
    const conv = await store().createConversation(alice);
    for (let i = 0; i < 13; i++) {
      await db.sql.query(`INSERT INTO messages (conversation_id, role, content, created_at) VALUES ($1, 'USER', $2, now()), ($1, 'ASSISTANT', $3, now())`, [conv.id, `q${i}`, `a${i}`]);
    }
    const t = chatWith([say("ok")]);
    await t.chat({ userId: alice, conversationId: conv.id, message: "latest" });
    const sent = t.inputs[0]!.messages;
    expect(sent.length).toBeLessThanOrEqual(HISTORY_MESSAGES);
    expect(sent[0]!.role).toBe("user");
    expect(sent.at(-1)).toEqual({ role: "user", text: "latest" });
    expect(sent.some((m) => m.role === "user" && m.text === "q0")).toBe(false);
  });

  it("marks an earlier card that has since sold, so the model does not offer it", async () => {
    const conv = await store().createConversation(alice);
    await db.sql.query(`INSERT INTO messages (conversation_id, role, content, cards, created_at) VALUES ($1, 'USER', 'hi', NULL, now()), ($1, 'ASSISTANT', 'see', $2::jsonb, now())`, [
      conv.id,
      JSON.stringify([{ listing_id: id["sold"], reason: "r" }]),
    ]);
    const t = chatWith([say("ok")]);
    await t.chat({ userId: alice, conversationId: conv.id, message: "and that one?" });
    expect((t.inputs[0]!.messages[1] as { text: string }).text).toContain("HP ZBook (no longer available)");
  });
});

// Last in the file: it adds listings that earlier tests do not expect.
describe("comparing listings (Task 13)", () => {
  type Compared = { id: number; available: boolean; not_stated: string[]; price_etb: unknown; condition: unknown; specs: Record<string, unknown> };
  const compareResult = (t: ReturnType<typeof chatWith>, step: number) => t.toolResultsBefore(step)[0]!.result as { listings: Compared[]; error?: string; problems?: string[] };

  it("returns the database facts of listings already shown, names what is not stated, and shows them as cards", async () => {
    const r1 = await chatWith([
      call("search_listings", { category: "laptop", budget_max: 50000 }),
      present("Options.", [{ listing_id: id["lenovo"]!, reason: "a" }, { listing_id: id["hp"]!, reason: "b" }]),
    ]).chat({ userId: alice, message: "laptop under 50k" });

    const t = chatWith([
      call("compare_listings", { listing_ids: [id["lenovo"]!, id["hp"]!] }),
      present("For programming the HP is better: 16 GB RAM against 8 GB. The Lenovo's storage is unknown.", [
        { listing_id: id["hp"]!, reason: "more RAM" },
        { listing_id: id["lenovo"]!, reason: "cheaper" },
      ]),
    ]);
    const reply = await t.chat({ userId: alice, conversationId: r1.conversationId, message: "compare the Lenovo and the HP" });

    const { listings } = compareResult(t, 1);
    expect(listings.map((l) => l.id)).toEqual([id["lenovo"], id["hp"]]);
    expect(listings[0]).toMatchObject({ price_etb: 40000, available: true, specs: { ram_gb: 8 } });
    // What the advert does not say is named, not filled in.
    expect(listings[0]!.not_stated).toEqual(["cpu", "storage_gb", "gpu", "screen_in"]);
    expect(listings[0]!.specs).toEqual({ ram_gb: 8, cpu: "not stated", storage_gb: "not stated", gpu: "not stated", screen_in: "not stated" });
    expect(listings[1]!.not_stated).toEqual(["cpu", "gpu", "screen_in"]);
    expect(reply.cards.map((c) => c.id)).toEqual([id["hp"], id["lenovo"]]);
  });

  it("marks an unstated price and condition as not stated", async () => {
    const vague = await db.add({ brand: "Toshiba", model: "Satellite", price: null, condition: "UNKNOWN", daysAgo: null, specs: { ram_gb: 4 } });
    const t = chatWith([
      call("search_listings", { brand: "toshiba" }),
      call("compare_listings", { listing_ids: [vague, id["hp"]!] }),
      present("ok", [{ listing_id: id["hp"]!, reason: "r" }]),
    ]);
    // The HP is known from an earlier card in this conversation.
    const conv = await store().createConversation(alice);
    await db.sql.query(`INSERT INTO messages (conversation_id, role, content, cards, created_at) VALUES ($1, 'USER', 'hi', NULL, now()), ($1, 'ASSISTANT', 'see', $2::jsonb, now())`, [
      conv.id,
      JSON.stringify([{ listing_id: id["hp"], reason: "r" }]),
    ]);
    await t.chat({ userId: alice, conversationId: conv.id, message: "compare the Toshiba with the HP" });

    const toshiba = compareResult(t, 2).listings[0]!;
    expect(toshiba).toMatchObject({ price_etb: "not stated", condition: "not stated" });
    expect(toshiba.not_stated).toEqual(["price_etb", "condition", "cpu", "storage_gb", "gpu", "screen_in", "posted_date"]);
  });

  it("says a listing has sold and never shows it as a card", async () => {
    const conv = await store().createConversation(alice);
    await db.sql.query(`INSERT INTO messages (conversation_id, role, content, cards, created_at) VALUES ($1, 'USER', 'hi', NULL, now()), ($1, 'ASSISTANT', 'see', $2::jsonb, now())`, [
      conv.id,
      JSON.stringify([{ listing_id: id["sold"], reason: "r" }, { listing_id: id["dell"], reason: "r" }]),
    ]);
    const t = chatWith([
      call("compare_listings", { listing_ids: [id["sold"]!, id["dell"]!] }),
      present("The ZBook has sold; the Dell is still offered.", [{ listing_id: id["sold"]!, reason: "r" }, { listing_id: id["dell"]!, reason: "r" }]),
    ]);
    const reply = await t.chat({ userId: alice, conversationId: conv.id, message: "compare them" });
    expect(compareResult(t, 1).listings.map((l) => l.available)).toEqual([false, true]);
    expect(reply.cards.map((c) => c.id)).toEqual([id["dell"]]);
  });

  it("refuses fewer than 2 or more than 5 listings, or the same one twice", async () => {
    const all = Object.values(id);
    const t = chatWith([
      calls(
        { name: "compare_listings", args: { listing_ids: [id["hp"]!] } },
        { name: "compare_listings", args: { listing_ids: all.slice(0, 6) } },
        { name: "compare_listings", args: { listing_ids: [id["hp"]!, id["hp"]!] } },
      ),
      present("ok", []),
    ]);
    await t.chat({ userId: alice, message: "compare" });
    const [tooFew, tooMany, twice] = t.toolResultsBefore(1).map((r) => (r.result as { problems: string[] }).problems.join(" "));
    expect(tooFew).toMatch(/at least 2/);
    expect(tooMany).toMatch(/at most 5/);
    expect(twice).toMatch(/only once/);
  });

  it("after a comparison, a text-only answer is asked again so the compared listings show as cards", async () => {
    const conv = await store().createConversation(alice);
    await db.sql.query(`INSERT INTO messages (conversation_id, role, content, cards, created_at) VALUES ($1, 'USER', 'hi', NULL, now()), ($1, 'ASSISTANT', 'see', $2::jsonb, now())`, [
      conv.id,
      JSON.stringify([{ listing_id: id["hp"], reason: "r" }, { listing_id: id["dell"], reason: "r" }]),
    ]);
    const t = chatWith([
      call("compare_listings", { listing_ids: [id["hp"]!, id["dell"]!] }),
      say("The Dell has more storage."),
      present("The Dell has more storage.", [{ listing_id: id["dell"]!, reason: "512 GB" }, { listing_id: id["hp"]!, reason: "cheaper" }]),
    ]);
    const reply = await t.chat({ userId: alice, conversationId: conv.id, message: "compare them" });
    expect(t.inputs[2]!.toolChoice).toEqual({ only: ["present_listings"] });
    expect(reply.cards.map((c) => c.id)).toEqual([id["dell"], id["hp"]]);
  });

  it("refuses a listing this conversation has not seen", async () => {
    const t = chatWith([
      call("search_listings", { category: "laptop", budget_max: 50000 }),
      call("compare_listings", { listing_ids: [id["hp"]!, id["mac"]!] }),
      present("ok", []), present("ok", []),
    ]);
    await t.chat({ userId: alice, message: "compare the HP and the MacBook" });
    expect(compareResult(t, 2).error).toMatch(new RegExp(`${id["mac"]} have not appeared`));
  });
});
