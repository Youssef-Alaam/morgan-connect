/** A stored chat message, as far as the quote check needs to see it. */
export interface QuoteSource {
  role: string;
  text: string;
}

export type QuoteRefusal = 'empty' | 'too-short' | 'not-found';

export type QuoteResult = { found: true; quote: string } | { found: false; reason: QuoteRefusal };

/**
 * Removed, never turned into spaces: format characters (zero-width, bidi marks, soft hyphen, BOM),
 * default-ignorable code points (variation selectors, U+034F) and the Arabic tatweel, which writers
 * use as decoration ("حـذف").
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u0640]/gu;
const WHITESPACE = /\s+/gu;
const WORD_CHAR = /[\p{L}\p{N}\p{M}_']/u;
/** Scripts written without spaces between words: a quote in them is measured in characters. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const UNSPACED_ALL = new RegExp(UNSPACED.source, 'gu');
const MIN_WORDS = 2;
const MIN_UNSPACED_CHARS = 4;

/** Arabic-Indic (U+0660) and Persian (U+06F0) digits as ASCII; NFKC leaves them alone. */
const asciiDigits = (text: string): string =>
  text.replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, (d) => String(d.charCodeAt(0) % 16));

/** NFKC, invisibles stripped, digits as ASCII, whitespace collapsed to one space, ends trimmed. Case is kept. */
export function normaliseQuote(text: string): string {
  return asciiDigits(text.normalize('NFKC').replace(INVISIBLE, '')).replace(WHITESPACE, ' ').trim();
}

/** A clean edge: nothing there, a non-word character, or two letters of a script without spaces. */
const cleanEdge = (outside: string | undefined, inside: string | undefined): boolean =>
  outside === undefined ||
  !WORD_CHAR.test(outside) ||
  (UNSPACED.test(outside) && inside !== undefined && UNSPACED.test(inside));

/** True when `needle` occurs in `haystack` starting and ending on a word edge, not inside a word. */
function occursAsWords(haystack: string, needle: string): boolean {
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = haystack.slice(0, at).at(-1);
    const after = haystack.slice(at + needle.length)[0];
    if (cleanEdge(before, needle[0]) && cleanEdge(after, needle.at(-1))) return true;
  }
  return false;
}

/** Two words, or for a script written without spaces, four of its characters. */
const longEnough = (quote: string): boolean =>
  quote.split(' ').length >= MIN_WORDS ||
  (quote.match(UNSPACED_ALL)?.length ?? 0) >= MIN_UNSPACED_CHARS;

/**
 * Is `quote` word for word in the person's own messages? Only `user` rows count: a tool result, a
 * fetched page, a file, a mail, Morgan's own reply or a summary never does, whatever is passed in.
 * The match is exact after normalisation, so a look-alike letter or a zero-width character in
 * place of a space is not the person's words. A quote under two words (or, in Chinese, Japanese,
 * Thai, Lao, Khmer or Burmese, under four characters) proves nothing and is refused.
 */
export function findQuote(messages: readonly QuoteSource[], quote: string): QuoteResult {
  const wanted = normaliseQuote(quote);
  if (wanted === '') return { found: false, reason: 'empty' };
  if (!longEnough(wanted)) return { found: false, reason: 'too-short' };
  const said = messages.some(
    (m) => m.role === 'user' && occursAsWords(normaliseQuote(m.text), wanted),
  );
  return said ? { found: true, quote: wanted } : { found: false, reason: 'not-found' };
}
