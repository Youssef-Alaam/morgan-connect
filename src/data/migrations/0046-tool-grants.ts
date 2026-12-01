import { type Kysely, sql } from 'kysely';

/**
 * The `sandbox` and `browser` grants on a person's profile (M3-7b). A row means granted; no row
 * is `off`. User data under RLS: a person reads only their own. Only the admin's named function
 * writes one, so a member cannot grant themselves; it writes the audit row in the same step.
 */
const SAFE = sql.raw('security definer set search_path = pg_catalog, public, pg_temp');
const ME = sql`nullif(current_setting('app.user_id', true), '')::uuid`;
const WS = sql`nullif(current_setting('app.workspace_id', true), '')::uuid`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table tool_grants (user_id uuid not null, workspace_id uuid not null,
    grant_name text not null check (grant_name in ('sandbox', 'browser')),
    created_at timestamptz not null default now(), primary key (user_id, grant_name),
    foreign key (user_id, workspace_id) references users (id, workspace_id) on delete cascade)`.execute(
    db,
  );
  await sql`alter table tool_grants enable row level security`.execute(db);
  await sql`alter table tool_grants force row level security`.execute(db);
  // Reads only: with no policy for writes, a person's own insert is refused too.
  await sql`create policy own_rows on tool_grants for select
    using (user_id = ${ME} and workspace_id = ${WS})`.execute(db);
  await sql`create function public.admin_set_grant(p_user uuid, p_grant text, p_on boolean)
    returns boolean language plpgsql ${SAFE} as $$
    declare v_me uuid := ${ME}; v_ws uuid := ${WS}; v_ok boolean;
    begin
      if v_me is null or v_ws is null then return false; end if;
      v_ok := coalesce(p_grant in ('sandbox', 'browser') and p_on is not null, false)
        and exists (select 1 from public.users u where u.id = p_user and u.workspace_id = v_ws)
        and exists (select 1 from public.users a
          where a.id = v_me and a.role = 'admin' and a.workspace_id = v_ws);
      insert into public.audit_log (channel, chat_id, user_id, workspace_id, tool, action_type,
        changes_state, arg_names, extra_args, args_sha256, decision, outcome, subject_user_id, reason)
        values ('admin', 'grant', v_me, v_ws, 'admin.grant.set', 'admin.grant', true,
        '{}', 0, encode(sha256(convert_to(coalesce(p_grant, ''), 'UTF8')), 'hex'), 'auto',
        case when v_ok then 'ok' else 'refused' end, p_user,
        left(coalesce(p_grant, '') || case when p_on then ' on' else ' off' end, 40));
      if not v_ok then return false; end if;
      if p_on then
        insert into public.tool_grants (user_id, workspace_id, grant_name)
          values (p_user, v_ws, p_grant) on conflict do nothing;
      else
        delete from public.tool_grants where user_id = p_user and grant_name = p_grant;
      end if;
      return true;
    end $$`.execute(db);
  await sql`revoke execute on function public.admin_set_grant(uuid, text, boolean)
    from public`.execute(db);
}
