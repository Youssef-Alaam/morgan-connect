import { type Kysely, sql } from 'kysely';

/**
 * A ledger row is either a model answer or a safety check (M3-3a). Safety checks are logged per
 * person against the admin's key but do not count against that person's own budget.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table usage_ledger add column purpose text not null default 'answer'
    check (purpose in ('answer', 'safety'))`.execute(db);
}
