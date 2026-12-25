import { describe, expect, it } from "vitest";
import { removeStrayWords, strayLetters, strayWords } from "./strayLetters.ts";

describe("strayLetters", () => {
  it("finds the letters of other scripts seen in live Amharic replies", () => {
    expect(strayLetters("የላፕቶፕዎን የബጀት መጠን ይንገሩኝ?")).toEqual(["ബ"]);
    expect(strayLetters("ከተกำหนด bəjetዎ በታች")).toEqual(["ก", "ำ", "ห", "น", "ด", "ə"]);
    expect(strayLetters("ከተיኮሩት")).toEqual(["י"]);
    expect(strayLetters("አይنسሱ")).toEqual(["ن", "س"]);
  });

  it("accepts Ethiopic, A-Z, digits, punctuation and emoji", () => {
    expect(strayLetters("HP EliteBook 840 G5፣ 16 ጊባ ራም፣ 60,000 ብር። Core i5-8350U ✅ (SSD)!")).toEqual([]);
    expect(strayLetters("Here are some laptops within your 80k budget.")).toEqual([]);
  });
});

describe("strayWords and removeStrayWords", () => {
  it("names the broken words and drops only them", () => {
    expect(strayWords("16 ጂቢ ራም እና የ10ኛ ትውልድ 处理器 አለው።")).toEqual(["处理器"]);
    expect(removeStrayWords("16 ጂቢ ራም እና የ10ኛ ትውልድ 处理器 አለው።")).toBe("16 ጂቢ ራም እና የ10ኛ ትውልድ አለው።");
    expect(removeStrayWords("ሰላም! ላፕቶፕ ለመግዛት በጀት ምን ያህል ነው?")).toBe("ሰላም! ላፕቶፕ ለመግዛት በጀት ምን ያህል ነው?");
    expect(removeStrayWords("ማረጋገጥዎን አይنسሱ።")).toBe("ማረጋገጥዎን");
  });
});
