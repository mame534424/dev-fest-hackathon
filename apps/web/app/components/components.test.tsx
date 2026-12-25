import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { STRINGS } from "../../lib/i18n";
import { bareCard, fullCard } from "../../lib/testCards";
import { DetailsSheet } from "./DetailsSheet";
import { ListingCardView } from "./ListingCardView";

// Rendered to HTML and read as text: what a person would see.
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const noop = () => {};

function card(c = fullCard(), reason?: string, lang: "en" | "am" = "en") {
  return renderToStaticMarkup(<ListingCardView card={c} reason={reason} t={STRINGS[lang]} onDetails={noop} onOpenPost={noop} />);
}

describe("ListingCardView", () => {
  it("shows name, price, key specs, condition, location, shop, age, freshness and the source", () => {
    const text = textOf(card(fullCard(), "16 GB RAM for coding"));
    for (const part of [
      "Lenovo ThinkPad T480S",
      "58,500 ETB",
      'i7-8650U · 16 GB RAM · 512 GB · Intel UHD 620 · 14"',
      "Used · Bole · Nat Computers",
      "Posted 2 days ago",
      "Recent",
      "Why: 16 GB RAM for coding",
      "Posted 2 days ago · t.me",
      "Open post",
      "Details",
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("Not stated");
  });

  it("shows every missing fact as not stated, never blank or guessed", () => {
    const text = textOf(card(bareCard()));
    expect(text).toContain("Price not stated");
    expect(text).toContain("Condition not stated");
    expect(text).toContain("Post date unknown");
    expect(text).toContain("Date unknown"); // freshness badge
    expect(text).toContain("Specs not stated");
    // Each missing fact is said once: no extra "Not stated: Price, Condition" list repeating it.
    expect(text.match(/Condition not stated/g)).toHaveLength(1);
    expect(text).not.toContain("Not stated: Price");
    expect(text).not.toMatch(/\d+ ETB/);
    expect(text).not.toMatch(/\bUsed\b|\bNew\b/);
  });

  it("lists missing essential specs when some specs are stated", () => {
    expect(textOf(card(fullCard({ specs: { cpu: "i5" } })))).toContain("Not stated: RAM, Storage");
  });

  it("has no reason box outside the chat", () => {
    expect(textOf(card(fullCard()))).not.toContain("Why:");
  });

  it("uses the freshness colour that matches the label", () => {
    expect(card(fullCard({ freshness: { label: "possibly_outdated", ageDays: 60 } }))).toContain("text-rose-600");
    expect(card(fullCard({ freshness: { label: "confirm_price", ageDays: 12 } }))).toContain("text-amber-600");
  });

  it("renders in Amharic", () => {
    const text = textOf(card(bareCard(), undefined, "am"));
    expect(text).toContain("ዋጋ አልተገለጸም");
    expect(text).toContain("ማስታወቂያውን ክፈት");
  });

  it("escapes text from the advert instead of running it", () => {
    const html = card(fullCard({ title: '<img src=x onerror="alert(1)">', location: "<script>x</script>" }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
  });
});

describe("DetailsSheet", () => {
  const sheet = (c = fullCard(), reason?: string) =>
    textOf(renderToStaticMarkup(<DetailsSheet card={c} reason={reason} t={STRINGS.en} lang="en" onClose={noop} onOpenPost={noop} />));

  it("shows every spec and fact of a complete advert, the seller's claims apart, and questions", () => {
    const text = sheet(fullCard(), "fits");
    for (const part of [
      "Processor i7-8650U",
      "RAM 16 GB",
      "Storage 512 GB",
      "Condition Used",
      "Location Bole",
      "Warranty 3 months",
      "Shop Nat Computers",
      "Posted Dec 23, 2026",
      "Source t.me",
      "The seller says Not checked by us. battery: 90%",
      "Questions to ask the seller",
      "Is it still available?",
      "Confirm the price, condition and stock with the seller before you pay.",
    ]) {
      expect(text).toContain(part);
    }
  });

  it("marks every missing fact as not stated and asks about it", () => {
    const text = sheet(bareCard());
    for (const part of ["Processor Not stated", "RAM Not stated", "Storage Not stated", "Price Not stated", "Condition Not stated", "Location Not stated", "Warranty Not stated", "Posted Not stated", "What is the price?", "Is it new or used?"]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("The seller says");
    expect(text).not.toContain("Shop");
  });
});
