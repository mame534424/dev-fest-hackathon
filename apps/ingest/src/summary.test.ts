import { expect, it } from "vitest";
import { summaryLine } from "./summary.ts";

const collect = { collected: 9, added: 5, edited: 1, failed: 0, incomplete: [] as string[] };
const extract = { extracted: 4, skipped: 1, failed: 1, stillPending: 0, pendingReason: null, inserted: 3, updated: 1, retired: 0 };
const embed = { embedded: 3, missing: 0, missingReason: null };

it("says what was done and that nothing is left", () => {
  expect(summaryLine(collect, extract, embed)).toBe(
    "run finished: posts: 9 read, 5 new, 1 edited, 4 extracted, 1 skipped, 1 failed; listings: 3 new, 1 updated, " +
      "0 no longer offered, 3 embedded; left for the next run: nothing",
  );
});
it("says what is left and why", () => {
  const line = summaryLine(
    { ...collect, incomplete: ["shop_a"] },
    { ...extract, stillPending: 7, pendingReason: "Gemini's daily quota is used up" },
    { ...embed, missing: 2, missingReason: "Gemini HTTP 503" },
  );
  expect(line).toContain("channels not read completely: shop_a; 7 posts pending (Gemini's daily quota is used up); 2 listings without a vector (Gemini HTTP 503)");
});
