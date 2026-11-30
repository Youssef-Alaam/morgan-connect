/**
 * Does the quote ask for this kind of action, in English, French or Arabic (M3-4b review)? Explicit
 * word lists, no built forms. A word not on a list is refused (fail closed); the lists grow from
 * the refusals M3-4c logs. Words that are often nouns ("the test", "a message from Sara", "the email", "شغل" as
 * work) count only at the start of the quote or after a polite opener ("please", "can you", "ممكن").
 */

export type Asked = 'asked' | 'not-asked' | 'negated';

interface Words {
  plain: string;
  /** Count only first, or after a polite opener. */
  cautious: string;
}

const LISTS: Readonly<Record<string, Words>> = {
  create: {
    plain:
      'save saves saved saving write writes wrote written writing add adds added adding create ' +
      'creates created creating make makes made making capture captures captured capturing store ' +
      'stores stored storing jot jots jotted jotting enregistre enregistrez enregistrer sauvegarde ' +
      'sauvegardez sauvegarder écris écrivez écrire ajoute ajoutez ajouter crée créez créer garde ' +
      'gardez garder احفظ اكتب أضف أنشئ اعمل خزن',
    cautious: 'note noted noting record recorded log logged note notez noter سجل دون',
  },
  overwrite: {
    plain:
      'updated updating changed changing edit edits edited editing ' +
      'replace replaces replaced replacing overwrite overwrites overwrote overwritten overwriting ' +
      'rewrite rewrites rewrote rewritten rewriting fixed fixing modifie modifiez ' +
      'modifier changez changer remplace remplacez remplacer corrige corrigez corriger mets_à_jour ' +
      'mettez_à_jour mettre_à_jour عدل استبدل',
    cautious: 'update updates change changes fix fixes غير حدث بدل',
  },
  delete: {
    plain:
      'delete deletes deleted deleting remove removes removed removing erase erases erased erasing ' +
      'trashed discard discards discarded discarding supprime supprimez supprimer efface ' +
      'effacez effacer enlève enlevez enlever retire retirez retirer احذف امسح شيل أزل ألغ',
    cautious: 'trash clear cleared drop dropped',
  },
  send: {
    plain:
      'send sends sent sending emailed emailing mailed mailing forwarded forwarding replied replying shared sharing ' +
      'envoie envoyez envoyer transfère transférez transférer réponds répondez répondre partage ' +
      'partagez partager écris_à écrivez_à أرسل ابعت ابعث شارك',
    cautious:
      'email emails mail mails forward forwards reply replies share shares message messaged text texted tell told post posted حول رد',
  },
  execute: {
    plain:
      'run runs ran running execute executes executed executing launch launches launched launching ' +
      'install installs installed installing deploy deploys deployed deploying lance lancez lancer ' +
      'exécute exécutez exécuter installe installez installer déploie déployez déployer نفذ ثبت',
    cautious: 'شغل build built start test ابن',
  },
};

const POLITE = new Set(
  fold(
    'please pls plz kindly can could would will you just ممكن لو سمحت من فضلك رجاء ' +
      'stp svp s il te plaît peux peut pouvez tu vous',
  ).split(' '),
);
const NEGATORS = new Set(
  fold('not no never stop without nor ne n jamais لا ما لن لم مش ليس بلاش ممنوع').split(' '),
);
const AFTER_NEGATORS = new Set(['pas', 'jamais']);
const NEGATION_REACH = 3;

/** Accents and Arabic diacritics off, tatweel and invisibles out, Arabic letter variants merged. */
function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\p{Mn}\p{Cf}\p{Default_Ignorable_Code_Point}ـ]/gu, '')
    .replace(/ة/gu, 'ه')
    .replace(/ى/gu, 'ي')
    .replace(/[‘’]/gu, "'")
    .toLowerCase();
}

const tokens = (text: string): string[] =>
  fold(text)
    .replace(/n't\b/gu, ' not')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== '');

/** The token, and the token without one or two Arabic proclitics (و ف ب ل س). */
function variants(token: string): string[] {
  const out = [token];
  for (let rest = token, i = 0; i < 2 && /^[وفبلس]..+/u.test(rest); i++) {
    rest = rest.slice(1);
    out.push(rest);
  }
  return out;
}

interface Entry {
  words: string[];
  cautious: boolean;
}

const entriesOf = (list: string, cautious: boolean): Entry[] =>
  fold(list)
    .split(' ')
    .map((phrase) => ({ words: phrase.split('_'), cautious }));

const ENTRIES = new Map(
  Object.entries(LISTS).map(([type, words]) => [
    type,
    [...entriesOf(words.plain, false), ...entriesOf(words.cautious, true)],
  ]),
);

const matchesAt = (said: string[], at: number, words: string[]): boolean =>
  words.every((word, i) => variants(said[at + i] ?? '').includes(word));

/** First, or after nothing but polite words. */
const leading = (said: string[], at: number): boolean =>
  said.slice(0, at).every((token) => POLITE.has(token));

/** A negator up to three words before, or `pas` / `jamais` right after (French). */
function negated(said: string[], at: number, length: number): boolean {
  const before = said.slice(Math.max(0, at - NEGATION_REACH), at);
  const after = said.slice(at + length, at + length + 2);
  return (
    before.some((token) => variants(token).some((v) => NEGATORS.has(v))) ||
    after.some((token) => AFTER_NEGATORS.has(token))
  );
}

/** Did the words ask for this action type, not ask, or say not to? */
export function asks(quote: string, actionType: string): Asked {
  const said = tokens(quote);
  const entries = ENTRIES.get(actionType) ?? [];
  let refused = false;
  for (let at = 0; at < said.length; at++) {
    for (const { words, cautious } of entries) {
      if (!matchesAt(said, at, words) || (cautious && !leading(said, at))) continue;
      if (!negated(said, at, words.length)) return 'asked';
      refused = true;
    }
  }
  return refused ? 'negated' : 'not-asked';
}
