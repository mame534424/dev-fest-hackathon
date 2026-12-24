import type { CollectSummary } from "./collect.ts";
import type { EmbedSummary } from "./embed.ts";
import type { ProcessSummary } from "./process.ts";

/** The last line of a run: what was done, what is left and why. */
export function summaryLine(collect: CollectSummary, extract: ProcessSummary, embed: EmbedSummary): string {
  const left = [
    collect.incomplete.length > 0 && `channels not read completely: ${collect.incomplete.join(", ")}`,
    extract.stillPending > 0 && `${extract.stillPending} posts pending (${extract.pendingReason})`,
    embed.missing > 0 && `${embed.missing} listings without a vector (${embed.missingReason})`,
  ].filter(Boolean);
  return (
    `run finished: posts: ${collect.collected} read, ${collect.added} new, ${collect.edited} edited, ${extract.extracted} extracted, ` +
    `${extract.skipped} skipped, ${extract.failed} failed; listings: ${extract.inserted} new, ${extract.updated} updated, ` +
    `${extract.retired} no longer offered, ${embed.embedded} embedded; left for the next run: ${left.join("; ") || "nothing"}`
  );
}
