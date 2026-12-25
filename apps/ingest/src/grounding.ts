// Checks that numbers from the model are really in the advert. This is what stops an invented price.

/** Every plain number in the text. "1,920" gives 1920 as well as 1 and 920. */
function numbersIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const [n] of text.matchAll(/\d+(?:\.\d+)?/g)) found.add(Number(n));
  for (const [n] of text.matchAll(/\d+/g)) found.add(Number(n));
  for (const [n] of text.matchAll(/\d{1,3}(?:[,.' ’]\d{3})+(?!\d)/g)) found.add(Number(n.replace(/\D/g, "")));
  return found;
}

export function priceIsInText(price: number, text: string): boolean {
  const numbers = numbersIn(text);
  if (numbers.has(price)) return true;
  // "45k", "45.5 K", "45 ሺ", "45 shi", "45-48k"
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(?:\s*[-–/]\s*(\d+(?:\.\d+)?))?\s*(?:k\b|ሺ|shi\b|thousand)/giu)) {
    if ([m[1], m[2]].some((n) => n !== undefined && Math.round(Number(n) * 1000) === price)) return true;
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(?:m\b|million|ሚሊዮን)/giu)) {
    if (Math.round(Number(m[1]) * 1_000_000) === price) return true;
  }
  return false;
}

export function sizeIsInText(gb: number, text: string): boolean {
  const numbers = numbersIn(text);
  return numbers.has(gb) || numbers.has(gb / 1024) || numbers.has(gb / 1000);
}

/** True when every number inside `value` ("EliteBook 840 G5") also appears in the text. */
export function digitsAreInText(value: string, text: string): boolean {
  const runs = new Set(text.match(/\d+/g) ?? []);
  return (value.match(/\d+/g) ?? []).every((run) => runs.has(run));
}

/** True when most words of `value` are in the text. The model sometimes garbles Amharic letters. */
export function wordsAreInText(value: string, text: string): boolean {
  const split = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{M}\d]+/gu) ?? [];
  const known = new Set(split(text));
  const words = split(value);
  return words.length > 0 && words.filter((w) => known.has(w)).length / words.length >= 0.7;
}

export function saysSold(text: string): boolean {
  return /\bsold\b|ተሽጧል|ተሸጧል|ተሽጣል|ተሽጠዋል|ተሸጠ/iu.test(text);
}

export function saysUsed(text: string): boolean {
  return /\bu[sz]ed\b|\bsecond[ -]?hand\b|\bpre-?owned\b|ያገለገለ|ዩዝድ/iu.test(text);
}

/** "Addis" is Amharic for new, but "Addis Ababa" is only the city. */
export function saysNew(text: string): boolean {
  return /\bnew\b|\bsealed\b|\bpacked\b|አዲስ|\baddis\b|\badis\b/iu.test(text.replace(/new\s+arrivals?|\badd?is[\s,]*ab\w*/giu, ""));
}

/** True when the text names a laptop processor: "i5", "Ryzen 7", "Ultra 7", "M5Pro". */
export function namesCpu(text: string): boolean {
  return /\bi[3579]\b|\bryzen\b|\bultra\s?[579]\b|\bm[1-9]\s?(?:pro|max|ultra)?\b/iu.test(text);
}
