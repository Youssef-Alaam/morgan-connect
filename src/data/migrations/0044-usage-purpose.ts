import { type Kysely, sql } from 'kysely';

/** Safety checks (M3-3a) are logged per person against the admin's key, not in the person's budget. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table usage_ledger add column purpose text not null default 'answer'
    check (purpose in ('answer', 'safety'))`.execute(db);
}
