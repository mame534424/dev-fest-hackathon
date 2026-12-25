// The chat model sometimes slips letters of another script into an Amharic word: Malayalam
// "የബጀት", Thai "ከተกำหนด", Hebrew "ከተיኮሩት", Arabic "የተجهز", Chinese "处理器", Latin "bəjet"
// (Task 12 eval). The assistant only ever writes Ethiopic letters and plain A-Z (brand names,
// units), so any other letter is a mistake.

/** A letter that is neither Ethiopic nor A-Z. Digits, punctuation and emoji are not letters. */
const STRAY = /[^\P{L}\p{Script=Ethiopic}A-Za-z]/u;
const STRAY_ALL = new RegExp(STRAY.source, "gu");

/** The distinct stray letters in `text`, in order of appearance (empty when the text is clean). */
export function strayLetters(text: string): string[] {
  return [...new Set(text.match(STRAY_ALL) ?? [])];
}

/** The distinct words (split on spaces) that contain a stray letter. */
export function strayWords(text: string): string[] {
  return [...new Set(text.split(/\s+/).filter((w) => STRAY.test(w)))];
}

/**
 * Last resort, when a rewrite still has stray letters: drop each word that contains one. A missing
 * word reads better than a broken one, and the sentence around it is usually still clear.
 */
export function removeStrayWords(text: string): string {
  return text
    .split(/(\s+)/)
    .filter((part) => !STRAY.test(part))
    .join("")
    .replace(/\s+([።፣፤፡,.!?])/gu, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}
