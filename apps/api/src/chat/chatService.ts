import { LLMError, LLMInvalidOutputError, LLMRequestError } from "../ai/errors.ts";
import type { ChatMessage, LLMProvider, Logger, ToolCall, ToolChoice, ToolResult } from "../ai/types.ts";
import { buildChatSystemPrompt, hasEthiopicScript } from "../prompts/chat.ts";
import type { SearchFilters } from "../search/filters.ts";
import type { ListingCard } from "../search/listingCard.ts";
import type { ListingReader } from "../search/listingReader.ts";
import type { SearchService } from "../search/searchListings.ts";
import type { ChatStore, SavedSearch, StoredCard, StoredMessage } from "./chatStore.ts";
import { findLooseningAgainstAll } from "./guards.ts";
import { removeStrayWords, strayWords } from "./strayLetters.ts";
import {
  compareListingsArgs,
  describeIssues,
  KEY_SPEC_NAMES,
  dropNulls,
  getListingArgs,
  listingForModel,
  MAX_PICKS,
  notStated,
  presentListingsArgs,
  searchListingsArgs,
  searchResultForModel,
  TOOLS,
  toSearchFilters,
} from "./tools.ts";

// One chat reply: the model decides what to do, the server enforces the rules.
//  - At most MAX_LOOKUPS searches/lookups per reply; then the model must finish.
//  - A later search in the same reply may not loosen an earlier one (guards.ts).
//  - Cards only for ids this conversation has seen from the database; facts re-read from it.
//  - Gemini down or out of quota: an honest reply that suggests Browse, never a 500.

export const MAX_LOOKUPS = 3;
/** Model calls in one reply: lookups, the final answer, and room for one correction. */
export const MAX_MODEL_STEPS = MAX_LOOKUPS + 2;
export const HISTORY_MESSAGES = 20;
export const MAX_MESSAGE_LENGTH = 1000;

export class ConversationNotFoundError extends Error {
  override name = "ConversationNotFoundError";
}

export interface ChatCard extends ListingCard {
  /** Why the assistant picked it. Written by the model, so it is advice, not a fact. */
  reason: string;
}

export interface ChatReply {
  conversationId: number;
  messageId: number;
  reply: string;
  cards: ChatCard[];
  /** True when the assistant could not answer (AI unavailable): the app should offer Browse. */
  suggestBrowse: boolean;
}

export interface ChatDeps {
  /** Undefined when no chat keys are configured: every reply is the fallback. */
  llm: LLMProvider | undefined;
  search: SearchService;
  store: ChatStore;
  cards: ListingReader;
  logger?: Logger;
}

export type ChatService = (input: { userId: number; conversationId?: number | undefined; message: string }) => Promise<ChatReply>;

const FALLBACK = {
  en: "Sorry, I can't answer right now: the AI service is busy or unavailable. Please try again in a minute, or use Browse to look through the listings yourself.",
  am: "ይቅርታ፣ አሁን መልስ መስጠት አልቻልኩም፤ የAI አገልግሎቱ ተይዟል ወይም አይገኝም። እባክዎ ከአንድ ደቂቃ በኋላ እንደገና ይሞክሩ፣ ወይም ዝርዝሮቹን ራስዎ ለማየት Browse ይጠቀሙ።",
};
const GAVE_UP = {
  en: "Sorry, I could not finish that answer. Please try asking again, a little more simply, or use Browse.",
  am: "ይቅርታ፣ መልሱን መጨረስ አልቻልኩም። እባክዎ በቀላሉ እንደገና ይጠይቁ፣ ወይም Browse ይጠቀሙ።",
};

export function createChatService(deps: ChatDeps): ChatService {
  const logger = deps.logger ?? console;

  return async function chat({ userId, conversationId, message }) {
    const text = message.trim();
    const lang = hasEthiopicScript(text) ? "am" : "en";

    // 1. The conversation must belong to this user.
    const conversation = conversationId
      ? await deps.store.findConversation(conversationId, userId)
      : await deps.store.createConversation(userId);
    if (!conversation) throw new ConversationNotFoundError("Conversation not found.");

    // 2. Save the question first, so it is kept even if the AI fails.
    await deps.store.addUserMessage(conversation.id, text);
    const [history, knownIds] = await Promise.all([
      deps.store.recentMessages(conversation.id, HISTORY_MESSAGES),
      deps.store.knownListingIds(conversation.id),
    ]);

    // 3. Run the model.
    let outcome: TurnOutcome;
    if (!deps.llm) {
      outcome = { kind: "unavailable", reason: "no chat keys configured" };
    } else {
      try {
        outcome = await runTurn({
          llm: deps.llm,
          search: deps.search,
          cards: deps.cards,
          logger,
          messages: await toModelMessages(history, deps.cards),
          system: buildChatSystemPrompt({ lastSearch: conversation.requirements, latestMessage: text }),
          knownIds: new Set(knownIds),
        });
      } catch (err) {
        if (!isProviderFailure(err)) throw err;
        const kind = err instanceof LLMRequestError ? "AI request refused, check GEMINI_CHAT_MODEL" : "AI unavailable";
        logger.warn(`Chat: ${kind} (${(err as Error).name}: ${(err as Error).message})`);
        outcome = { kind: "unavailable", reason: (err as Error).name };
      }
    }

    // 4. Cards from the database, in the model's order, only for ids it was allowed to pick.
    let cards: ChatCard[] = [];
    let reply: string;
    let suggestBrowse = false;
    if (outcome.kind === "answer") {
      const found = await deps.cards.getCards(
        outcome.picks.map((p) => p.listing_id),
        { availableOnly: true },
      );
      cards = outcome.picks.flatMap((p) => {
        const card = found.get(p.listing_id);
        if (!card) return [];
        const { availability: _a, ...listing } = card;
        return [{ ...listing, reason: p.reason }];
      });
      reply = outcome.message;
    } else if (outcome.kind === "gave_up") {
      reply = GAVE_UP[lang];
      suggestBrowse = true;
    } else {
      reply = FALLBACK[lang];
      suggestBrowse = true;
    }

    // 5. Save the reply with its cards (ids and reasons only), the searches and the latest filters.
    const searches = outcome.kind === "unavailable" ? [] : outcome.searches;
    const last = searches.at(-1);
    const messageId = await deps.store.saveReply({
      conversationId: conversation.id,
      content: reply,
      cards: cards.map((c) => ({ listing_id: c.id, reason: c.reason })),
      searches,
      requirements: last ? last.filters : null,
    });

    return { conversationId: conversation.id, messageId, reply, cards, suggestBrowse };
  };
}

/**
 * Errors that mean "the AI could not answer" (quota, rejected keys, timeouts, a bad reply, a wrong
 * model name): every error class of the LLM layer extends LLMError. Anything else is a bug of ours.
 */
function isProviderFailure(err: unknown): boolean {
  return err instanceof LLMError;
}

// --- History --------------------------------------------------------------------------------

/** Stored messages as the model sees them. Earlier cards become a note with their ids and titles. */
async function toModelMessages(history: StoredMessage[], reader: ListingReader): Promise<ChatMessage[]> {
  const cardIds = history.flatMap((m) => m.cards?.map((c) => c.listing_id) ?? []);
  const cards = cardIds.length > 0 ? await reader.getCards(cardIds, { availableOnly: false }) : new Map();

  const messages: ChatMessage[] = [];
  for (const m of history) {
    if (m.role === "USER") {
      messages.push({ role: "user", text: m.content });
      continue;
    }
    let text = m.content;
    if (m.cards && m.cards.length > 0) {
      const lines = m.cards.map((c, i) => {
        const card = cards.get(c.listing_id);
        const title = card ? card.title : "listing";
        const gone = card && card.availability !== "ACTIVE" && card.availability !== "UNKNOWN" ? " (no longer available)" : "";
        return `${i + 1}. id ${c.listing_id}: ${title}${gone}`;
      });
      text += `\n[Shown as cards:\n${lines.join("\n")}]`;
    }
    messages.push({ role: "model", text });
  }
  // The history must start with the user (a reply is always to something they said).
  while (messages[0]?.role === "model") messages.shift();
  return messages;
}

// --- One reply ------------------------------------------------------------------------------

type TurnOutcome =
  | { kind: "answer"; message: string; picks: StoredCard[]; searches: SavedSearch[] }
  | { kind: "gave_up"; searches: SavedSearch[] }
  | { kind: "unavailable"; reason: string };

interface TurnInput {
  llm: LLMProvider;
  search: SearchService;
  cards: ListingReader;
  logger: Logger;
  messages: ChatMessage[];
  system: string;
  /** Ids from earlier in the conversation. Ids returned in this reply are added as they come. */
  knownIds: Set<number>;
}

async function runTurn(input: TurnInput): Promise<TurnOutcome> {
  const { llm, logger } = input;
  const messages = [...input.messages];
  const known = new Set(input.knownIds);
  const searchesThisTurn: SearchFilters[] = [];
  const saved: SavedSearch[] = [];
  let lookups = 0;
  let invalidOutputRetried = false;
  let emptyPicksQuestioned = false;
  /** Set after a text-only answer that followed a successful search: the next call must finish with present_listings. */
  let mustPresent = false;
  let strayLettersQuestioned = false;
  /** Listings returned by searches, and available listings compared, in THIS reply (not earlier ones). */
  let foundThisTurn = 0;

  for (let step = 0; step < MAX_MODEL_STEPS; step++) {
    const toolChoice: ToolChoice = lookups >= MAX_LOOKUPS || mustPresent ? { only: ["present_listings"] } : "auto";

    let out;
    try {
      out = await llm.chatWithTools({ system: input.system, messages, tools: TOOLS, toolChoice, temperature: 0.3 });
    } catch (err) {
      // An empty or malformed answer: ask once more, then give up.
      if (err instanceof LLMInvalidOutputError && !invalidOutputRetried) {
        invalidOutputRetried = true;
        logger.warn(`Chat: the model gave no usable answer (${err.message}); asking again.`);
        continue;
      }
      throw err;
    }

    // Names and counts only: user text and listing facts never go into the log.
    logger.info(`Chat step ${step + 1}: ${out.toolCalls.length > 0 ? out.toolCalls.map((c) => c.name).join(", ") : "text only"}`);

    // Text only: the model is asking a question or giving advice. That ends the reply.
    if (out.toolCalls.length === 0) {
      const text = out.text.trim();
      // After a search that found listings, plain text shows no cards, yet it often says "here are
      // some laptops" (Task 12 eval). Ask once more, allowing only present_listings; empty picks
      // are then accepted as the model's choice (e.g. a real follow-up question).
      if (text && foundThisTurn > 0 && !mustPresent) {
        mustPresent = true;
        emptyPicksQuestioned = true;
        logger.warn("Chat: text-only answer after a search that found listings; asking for present_listings.");
        continue;
      }
      const stray = strayWords(text);
      if (text && stray.length > 0 && !strayLettersQuestioned) {
        strayLettersQuestioned = true;
        logger.warn(`Chat: reply has ${stray.length} word(s) with letters of another script; asking for a rewrite.`);
        messages.push({ role: "model", text });
        messages.push({ role: "user", text: rewriteRequest(stray) });
        continue;
      }
      if (text) return { kind: "answer", message: clean(text, logger), picks: [], searches: saved };
      continue;
    }

    const results: ToolResult[] = [];
    let final: { message: string; picks: StoredCard[] } | null = null;

    for (const call of out.toolCalls) {
      if (final) break; // anything after the final answer is ignored
      const respond = (result: unknown) => results.push({ name: call.name, ...(call.id ? { id: call.id } : {}), result });

      if (call.name === "present_listings") {
        const parsed = presentListingsArgs.safeParse(dropNulls(call.args));
        if (!parsed.success) {
          respond({ error: "Invalid arguments.", problems: describeIssues(parsed.error) });
          continue;
        }
        const picks = choosePicks(parsed.data.picks, known, logger);
        logger.info(`Chat: final answer with ${parsed.data.picks.length} pick(s), ${picks.length} kept.`);
        // The model searched, found listings, and shows none: often its message still says "here are
        // some laptops". Ask once whether that is really meant; a second empty answer is accepted.
        if (picks.length === 0 && foundThisTurn > 0 && !emptyPicksQuestioned) {
          emptyPicksQuestioned = true;
          respond({
            error: `No cards would be shown: picks is empty${parsed.data.picks.length > 0 ? " (the ids you gave were not in the results)" : ""}, but your search returned ${foundThisTurn} listing(s).`,
            what_to_do:
              "Call present_listings again with the listing ids from the results that fit. If really none fits, call it again with empty picks and a message that says none fits and why.",
          });
          continue;
        }
        const stray = strayWords(`${parsed.data.message} ${picks.map((p) => p.reason).join(" ")}`);
        if (stray.length > 0 && !strayLettersQuestioned) {
          strayLettersQuestioned = true;
          logger.warn(`Chat: final answer has ${stray.length} word(s) with letters of another script; asking for a rewrite.`);
          respond({ error: `Not shown: ${rewriteRequest(stray)}`, what_to_do: "Call present_listings again with the same picks." });
          continue;
        }
        final = {
          message: clean(parsed.data.message.trim(), logger),
          picks: picks.map((p) => ({ ...p, reason: clean(p.reason, logger) || p.reason })),
        };
        continue;
      }

      if (call.name !== "search_listings" && call.name !== "get_listing" && call.name !== "compare_listings") {
        respond({ error: `Unknown tool "${call.name}". Use search_listings, get_listing, compare_listings or present_listings.` });
        continue;
      }
      if (lookups >= MAX_LOOKUPS) {
        logger.warn(`Chat: lookup limit (${MAX_LOOKUPS}) reached; "${call.name}" was not run.`);
        respond({ error: `Limit of ${MAX_LOOKUPS} lookups per reply reached. Call present_listings now with what you have.` });
        continue;
      }
      lookups++;

      if (call.name === "get_listing") {
        respond(await runGetListing(call, input.cards, known));
      } else if (call.name === "compare_listings") {
        const result = await runCompare(call, input.cards, known);
        respond(result);
        // Like a search: the compared listings should be shown as cards (Task 13 live check).
        if (Array.isArray(result["listings"])) foundThisTurn += (result["listings"] as { available: boolean }[]).filter((l) => l.available).length;
      } else {
        const before = saved.length;
        respond(await runSearch(call, input.search, searchesThisTurn, saved, known, logger));
        if (saved.length > before) foundThisTurn += saved.at(-1)!.resultListingIds.length;
      }
    }

    if (final) return { kind: "answer", ...final, searches: saved };

    messages.push({ role: "model", ...(out.text ? { text: out.text } : {}), toolCalls: out.toolCalls });
    messages.push({ role: "tool", results });
  }

  logger.warn(`Chat: no final answer after ${MAX_MODEL_STEPS} model steps.`);
  return { kind: "gave_up", searches: saved };
}

/** Asks for the same answer again, quoting the broken words so the model sees what to fix. */
function rewriteRequest(words: string[]): string {
  return `These words contain letters of another script: ${words.map((w) => `"${w}"`).join(", ")}. Write the same reply again with each of them replaced by a correct Amharic word in Ethiopic letters (brand names and units may stay in Latin letters).`;
}

/** After the one rewrite: drop any word that still has a stray letter (strayLetters.ts). */
function clean(text: string, logger: Logger): string {
  if (strayWords(text).length === 0) return text;
  logger.warn("Chat: removed word(s) with letters of another script from the reply.");
  return removeStrayWords(text);
}

/** Picks the model may show: known ids only, no repeats, at most MAX_PICKS, reasons trimmed. */
function choosePicks(picks: StoredCard[], known: Set<number>, logger: Logger): StoredCard[] {
  const chosen: StoredCard[] = [];
  const seen = new Set<number>();
  for (const pick of picks) {
    if (!known.has(pick.listing_id)) {
      logger.warn(`Chat: dropped pick ${pick.listing_id}: not returned by any search in this conversation.`);
      continue;
    }
    if (seen.has(pick.listing_id)) continue;
    seen.add(pick.listing_id);
    chosen.push({ listing_id: pick.listing_id, reason: pick.reason.trim() });
    if (chosen.length === MAX_PICKS) break;
  }
  return chosen;
}

async function runSearch(
  call: ToolCall,
  search: SearchService,
  earlier: SearchFilters[],
  saved: SavedSearch[],
  known: Set<number>,
  logger: Logger,
): Promise<Record<string, unknown>> {
  const args = searchListingsArgs.safeParse(dropNulls(call.args));
  if (!args.success) return { error: "Invalid arguments.", problems: describeIssues(args.error) };
  const filters = toSearchFilters(args.data);
  if (!filters.success) return { error: "Invalid arguments.", problems: describeIssues(filters.error) };

  const loosened = findLooseningAgainstAll(earlier, filters.data);
  if (loosened.length > 0) {
    logger.warn(`Chat: refused a looser search (${loosened.map((l) => `${l.field} ${l.from} -> ${l.to}`).join(", ")}).`);
    return {
      error: "Refused: this search is looser than one you already made in this reply.",
      loosened: loosened.map((l) => `${l.field}: ${l.from} -> ${l.to}`),
      what_to_do: "Do not widen the search yourself. Tell the user what did not match and ask whether to change that limit.",
    };
  }
  earlier.push(filters.data);

  const result = await search(filters.data);
  for (const l of result.listings) known.add(l.id);
  saved.push({ query: filters.data.query ?? null, filters: args.data, resultListingIds: result.listings.map((l) => l.id) });
  return searchResultForModel(result, filters.data);
}

async function runGetListing(call: ToolCall, reader: ListingReader, known: Set<number>): Promise<Record<string, unknown>> {
  const args = getListingArgs.safeParse(dropNulls(call.args));
  if (!args.success) return { error: "Invalid arguments.", problems: describeIssues(args.error) };
  if (!known.has(args.data.listing_id)) {
    return { error: `Listing ${args.data.listing_id} has not appeared in this conversation. Search first.` };
  }
  const found = await reader.getCards([args.data.listing_id], { availableOnly: false });
  const card = found.get(args.data.listing_id);
  if (!card) return { error: `Listing ${args.data.listing_id} no longer exists.` };
  const available = card.availability === "ACTIVE" || card.availability === "UNKNOWN";
  return { listing: listingForModel(card), available, ...(available ? {} : { note: "This listing is sold or no longer offered." }) };
}

/** Facts of 2 to 5 listings this conversation has seen, re-read from the database, gaps named. */
async function runCompare(call: ToolCall, reader: ListingReader, known: Set<number>): Promise<Record<string, unknown>> {
  const args = compareListingsArgs.safeParse(dropNulls(call.args));
  if (!args.success) return { error: "Invalid arguments.", problems: describeIssues(args.error) };
  const ids = args.data.listing_ids;
  const unseen = ids.filter((listingId) => !known.has(listingId));
  if (unseen.length > 0) {
    return { error: `Listing(s) ${unseen.join(", ")} have not appeared in this conversation. Compare only listings from earlier cards or results.` };
  }
  const found = await reader.getCards(ids, { availableOnly: false });
  const missing = ids.filter((listingId) => !found.has(listingId));
  if (missing.length > 0) return { error: `Listing(s) ${missing.join(", ")} no longer exist.` };
  return {
    listings: ids.map((listingId) => {
      const card = found.get(listingId)!;
      const available = card.availability === "ACTIVE" || card.availability === "UNKNOWN";
      const gaps = notStated(card);
      // Unknown specs inline, next to that listing's own facts, so they are not mixed up between listings.
      const specs = { ...card.specs, ...Object.fromEntries(gaps.filter((k) => k in KEY_SPEC_NAMES).map((k) => [k, "not stated"])) };
      return { ...listingForModel(card), specs, available, not_stated: gaps };
    }),
    note: "not_stated lists what each advert does not say: call it unknown, never guess it. A listing with available false is sold or no longer offered.",
  };
}
