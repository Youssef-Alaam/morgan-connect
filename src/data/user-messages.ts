import type { Db } from './db.js';
import { latestSummary, type ChatKey } from './history.js';
import { type Owner, withOwner } from './tenancy.js';

/** The time stamp Morgan puts in front of every stored user message (`stamped` in core): not their words. */
const NOW_STAMP = /^\[Now: [^\]]*\] /u;

/**
 * Put by a channel in front of a message the person forwarded: its words are someone else's, so the
 * reader leaves the row out. A person who types it themselves only loses their own row (fails closed).
 */
export const FORWARDED_MARK = '[Forwarded message: not the person own words]';

/**
 * What this person said in this conversation, oldest first: their own `user` messages only, and only
 * those after the newest summary, because earlier ones were compacted away (M2-3b) and a new
 * conversation (`/new`, or the idle gap) clears the rows. Nothing else is ever returned, and Morgan's
 * own time stamp is taken off the front. A forwarded message is left out.
 */
export function loadUserMessages(
  db: Db,
  owner: Owner,
  chat: ChatKey,
): Promise<{ role: 'user'; text: string }[]> {
  return withOwner(db, owner, async (trx) => {
    const summary = await latestSummary(trx, chat);
    const rows = await trx
      .selectFrom('chat_messages')
      .select('text')
      .where('channel', '=', chat.channel)
      .where('chat_id', '=', chat.chatId)
      .where('role', '=', 'user')
      .where('id', '>', summary?.coversTo ?? '0')
      .orderBy('id')
      .execute();
    return rows
      .map(({ text }) => ({ role: 'user' as const, text: text.replace(NOW_STAMP, '') }))
      .filter(({ text }) => !text.startsWith(FORWARDED_MARK));
  });
}
