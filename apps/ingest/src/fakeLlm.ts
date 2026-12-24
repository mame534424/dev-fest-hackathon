import type { Llm } from "./llm.ts";

// Test double. Answers come from a list or a function; an Error in the list is thrown.
export class FakeLlm implements Llm {
  readonly embedModel = "fake-embed";
  readonly requests: { system: string; user: string }[] = [];
  readonly embedded: string[][] = [];
  readonly #answers: (string | object | Error)[] | ((user: string) => string | object | Error);
  constructor(answers: (string | object | Error)[] | ((user: string) => string | object | Error) = []) {
    this.#answers = answers;
  }

  async generateJson({ system, user }: { system: string; user: string }): Promise<string> {
    this.requests.push({ system, user });
    const answer = typeof this.#answers === "function" ? this.#answers(user) : this.#answers.shift();
    if (answer === undefined) throw new Error("FakeLlm has no answer left");
    if (answer instanceof Error) throw answer;
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  }
  async embed(texts: string[]): Promise<number[][]> {
    this.embedded.push(texts);
    return texts.map((t) => Array.from({ length: 768 }, (_, i) => ((t.charCodeAt(i % t.length) % 17) + 1) / 20));
  }
}

const blank = {
  category: "LAPTOP", brand: null, model: null, cpu: null, ram_gb: null, storage_gb: null, gpu: null, screen_in: null,
  camera_mp: null, battery_mah: null, resolution: null, smart: null, condition: "UNKNOWN", price_etb: null,
  price_negotiable: false, location: null, warranty: null, sold: false, seller_claims: [],
};
/** A model answer with the given items; everything not given is unknown. */
export const answer = (...items: object[]) => ({ is_listing: true, items: items.map((i) => ({ ...blank, ...i })) });
export const notAListing = { is_listing: false, items: [] };
