/** A stored chat message, as far as the quote check needs to see it. */
export interface QuoteSource {
  role: string;
  text: string;
}

export type QuoteRefusal = 'empty' | 'too-short' | 'not-found';

export type QuoteResult = { found: true; quote: string } | { found: false; reason: QuoteRefusal };

/** Invisible characters (zero-width, bidi marks, soft hyphen, BOM) are removed, never turned into spaces. */
const INVISIBLE = /\p{Cf}/gu;
const WHITESPACE = /\s+/gu;
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
const MIN_WORDS = 2;

/** NFC, invisibles stripped, whitespace collapsed to one space, ends trimmed. Case is kept. */
export function normaliseQuote(text: string): string {
  return text.normalize('NFC').replace(INVISIBLE, '').replace(WHITESPACE, ' ').trim();
}

/** True when `needle` occurs in `haystack` starting and ending on a word edge, not inside a word. */
function occursAsWords(haystack: string, needle: string): boolean {
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = haystack.slice(0, at).at(-1);
    const after = haystack.slice(at + needle.length)[0];
    const startsClean = before === undefined || !WORD_CHAR.test(before);
    const endsClean = after === undefined || !WORD_CHAR.test(after);
    if (startsClean && endsClean) return true;
  }
  return false;
}

/**
 * Is `quote` word for word in the person's own messages? Only `user` rows count: a tool result, a
 * fetched page, a file, a mail, Morgan's own reply or a summary never does, whatever is passed in.
 * The match is exact after normalisation, so a look-alike letter or a zero-width character in
 * place of a space is not the person's words. A quote under two words proves nothing and is refused.
 */
export function findQuote(messages: readonly QuoteSource[], quote: string): QuoteResult {
  const wanted = normaliseQuote(quote);
  if (wanted === '') return { found: false, reason: 'empty' };
  if (wanted.split(' ').length < MIN_WORDS) return { found: false, reason: 'too-short' };
  const said = messages.some(
    (m) => m.role === 'user' && occursAsWords(normaliseQuote(m.text), wanted),
  );
  return said ? { found: true, quote: wanted } : { found: false, reason: 'not-found' };
}
