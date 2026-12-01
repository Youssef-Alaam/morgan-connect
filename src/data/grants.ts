import { sql } from 'kysely';
import type { Db, Owner } from './db.js';
import { withOwner } from './tenancy.js';

/** The grant path (migration 0046); the app role may execute exactly this by name. */
export const GRANT_FUNCTIONS: readonly string[] = ['admin_set_grant(uuid, text, boolean)'];

/** The grants the admin has given this person (`sandbox`, `browser`); one not listed is `off`. */
export function grantsOf(db: Db, owner: Owner): Promise<string[]> {
  return withOwner(db, owner, async (trx) => {
    const rows = await trx.selectFrom('tool_grants').select('grant_name').execute();
    return rows.map((row) => row.grant_name).sort();
  });
}

/** The admin turns one grant on or off for a person. False when refused; audited either way. */
export async function setGrant(
  db: Db,
  caller: Owner,
  target: { userId: string; grant: string; on: boolean },
): Promise<boolean> {
  const { rows } = await withOwner(db, caller, (trx) =>
    sql<{ ok: boolean }>`select admin_set_grant(${target.userId}, ${target.grant},
      ${target.on}) as ok`.execute(trx),
  );
  return rows[0]?.ok === true;
}
