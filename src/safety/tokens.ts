/**
 * Addresses, links, hosts and IPs, compared as whole tokens (M3-4b review): a substring match lets
 * `ara@example.com` pass for `sara@example.com`. Both sides are folded the same way first, so a
 * full-width letter, an ideographic full stop or a zero-width character cannot dodge the regexes.
 */

const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** NFKC, invisibles removed, the ideographic full stop as a dot, lower case. */
const fold = (text: string): string =>
  text.normalize('NFKC').replace(INVISIBLE, '').replace(/。/gu, '.').toLowerCase();

const ADDRESS = /(?:mailto:)?[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s"'<>()]+/gu;
/** A bare domain such as `evil.test` or `evil.test/p`; not inside an address, a path or a word. */
const HOST =
  /(?<![\p{L}\p{N}@._\-/\\])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?::\d+)?(?:\/[^\s"'<>()]*)?/gu;
const IP = /(?<![\p{N}.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/[^\s"'<>()]*)?/gu;
const IPV6 = /\[[0-9a-f:]+\](?::\d+)?/gu;
const KINDS = [ADDRESS, LINK, HOST, IP, IPV6];

/** Edge punctuation off, and `mailto:` off the front. */
const trimmed = (token: string): string =>
  token
    .replace(/^[([{'"«<]+/u, '')
    .replace(/[.,;:!?)\]}'"»>]+$/u, '')
    .replace(/^mailto:/u, '');

/** Every address, link, bare host and IP literal in the text, folded and trimmed. */
export const references = (text: string): string[] => {
  const folded = fold(text);
  return KINDS.flatMap((kind) => folded.match(kind) ?? [])
    .map(trimmed)
    .filter((token) => token !== '');
};

const spaced = (text: string): string[] =>
  fold(text)
    .split(/\s+/u)
    .map(trimmed)
    .filter((token) => token !== '');

/** The host of a link, so a tool whose target is a host matches a link the person typed. */
const hostOf = (link: string): string =>
  link.replace(/^[a-z][a-z0-9+.-]*:\/\//u, '').replace(/[/:?#].*$/su, '');

/** What the person's words name, each as one whole token. */
export function namedIn(quote: string): { tokens: string[]; set: Set<string> } {
  const tokens = spaced(quote);
  const found = references(quote);
  return { tokens, set: new Set([...tokens, ...found, ...found.map(hostOf)]) };
}

/** True when the target is one token the words name, or a run of whole words in them (a command). */
export function names(said: ReturnType<typeof namedIn>, target: string): boolean {
  const parts = spaced(target);
  const [first, ...rest] = parts;
  if (first === undefined) return false;
  if (rest.length === 0) return said.set.has(first);
  return said.tokens.some((_, at) => parts.every((part, i) => said.tokens[at + i] === part));
}
