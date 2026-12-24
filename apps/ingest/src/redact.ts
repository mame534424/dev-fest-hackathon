// Removes phone numbers and personal contacts. Runs before a post is stored or sent to a model.
// Prices ("45,000"), model numbers and specs must survive.

export const REMOVED = "[contact removed]";

// What people put between the digits of a phone number. Never a newline: that would join two lines.
const SEP = String.raw`[ \t\u00a0.,\-\u2010-\u2015()/_*]{0,3}`;

const PATTERNS: RegExp[] = [
  // Emails, then links. Every link goes: shops link to profiles, groups and chat apps.
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\b(?:https?|tg):\/\/\S+/gi,
  /(?<![\w.])(?:w{2,4}\.\S+|(?:t|telegram|wa|m|fb|instagram|facebook|tiktok|whatsapp)\.(?:me|dog|com)\/\S*)/gi,
  // Any @word with a letter in it, also one starting with a digit. "@45,000", "@45k" and "@45000birr" are prices, "@5600MHz" a speed.
  /@(?!\d+(?:k|br|birr|etb|[mg]?hz)?\b)\w{3,}/gi,
  // Ethiopian numbers with a country code: +251 9..., 00251 9..., 251-011...
  new RegExp(String.raw`(?<![\d.,])(?:(?:\+|00)${SEP})?251${SEP}0?${SEP}[1-9](?:${SEP}\d){8}(?!\d)`, "g"),
  // Any other international number written with a plus.
  /(?<!\d)\+\d(?:[ \t\u00a0.\-()]{0,2}\d){9,14}(?!\d)/g,
  // Local mobile and landline: 09..., 07..., 011...
  new RegExp(String.raw`(?<!\d)(?<!\d[.,])0${SEP}[1-9](?:${SEP}\d){8}(?!\d)`, "g"),
  // Mobile without the leading zero: 9XXXXXXXX, 9XX XX XX XX, 9XX-XXX-XXX.
  /(?<![\d.,])[79]\d{2}[ \-]?(?:\d{2}[ \-]?\d{2}[ \-]?\d{2}|\d{3}[ \-]\d{3})(?![\d,])/g,
];

// "Call Abebe [contact removed]": the name is a personal detail too.
const NAME_BEFORE_CONTACT = new RegExp(
  String.raw`\b((?:[Cc]all|CALL|[Cc]ontact|CONTACT|[Tt]ext|[Aa]sk for)[ \t:]+)(?:\p{Lu}\p{L}+[ \t]*){1,2}[ \t:\-]*(?=\[contact removed\])`,
  "gu",
);

/** Turns decorative digits and letters into plain ones, so numbers can't hide in them. */
function toPlainCharacters(text: string): string {
  return text
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "")
    .replace(/([0-9])\ufe0f?\u20e3/g, "$1") // keycap emoji
    .replace(/[\u{1D400}-\u{1D7FF}\uff01-\uff5e]/gu, (ch) => ch.normalize("NFKC"));
}

export function redact(text: string): string {
  let out = toPlainCharacters(text);
  for (const pattern of PATTERNS) out = out.replace(pattern, REMOVED);
  return out.replace(NAME_BEFORE_CONTACT, "$1").trim();
}
