import type { EmbedRole } from "./framing.ts";
import type { Llm } from "./llm.ts";
import type { RoundPolicy } from "./process.ts";

// Test double. Answers come from a list or a function; an Error in the list is thrown.
export class FakeLlm implements Llm {
  readonly embedModel = "fake-embed";
  readonly requests: { system: string; user: string; temperature?: number }[] = [];
  readonly embedded: string[][] = [];
  readonly roles: EmbedRole[] = [];
  readonly #answers: (string | object | Error)[] | ((user: string) => string | object | Error);
  constructor(answers: (string | object | Error)[] | ((user: string) => string | object | Error) = []) {
    this.#answers = answers;
  }

  async generateJson({ system, user, temperature }: { system: string; user: string; temperature?: number }): Promise<string> {
    this.requests.push({ system, user, temperature });
    const answer = typeof this.#answers === "function" ? this.#answers(user) : this.#answers.shift();
    if (answer === undefined) throw new Error("FakeLlm has no answer left");
    if (answer instanceof Error) throw answer;
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  }
  async embed(texts: string[], role: EmbedRole): Promise<number[][]> {
    this.roles.push(role);
    this.embedded.push(texts);
    return texts.map((t) => Array.from({ length: 768 }, (_, i) => ((t.charCodeAt(i % t.length) % 17) + 1) / 20));
  }
}

/** Short waits that are easy to tell apart in tests: rounds wait 1000, then 2000. */
export const testRetry: RoundPolicy = { rounds: 3, firstWaitMs: 1000, maxWaitMs: 60_000, endRoundAfterFailures: 3, quotaWaits: 2 };

const blank = {
  category: "LAPTOP", brand: null, model: null, cpu: null, ram_gb: null, storage_gb: null, gpu: null, screen_in: null,
  camera_mp: null, battery_mah: null, resolution: null, smart: null, condition: "UNKNOWN", price_etb: null,
  price_negotiable: false, location: null, warranty: null, sold: false, seller_claims: [],
};
/** A model answer with the given items; everything not given is unknown. */
export const answer = (...items: object[]) => ({ is_listing: true, items: items.map((i) => ({ ...blank, ...i })) });
export const notAListing = { is_listing: false, items: [] };
