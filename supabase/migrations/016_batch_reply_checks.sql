-- Apply in the Supabase SQL Editor. Safe to re-run.
begin;

create or replace function public.oos_record_reply_checks(p_ids uuid[], p_checked_at timestamptz[])
returns void
language sql
security invoker
set search_path = ''
as $$
  with stamps as (
    select candidate.id, max(candidate.checked_at) as checked_at
    from unnest(p_ids, p_checked_at) as candidate(id, checked_at)
    where candidate.checked_at is not null
    group by candidate.id
  ),
  locked as materialized (
    select lead.id, stamps.checked_at
    from public.leads as lead
    join stamps on stamps.id = lead.id
    where lead.deleted_at is null
      and (lead.last_reply_checked_at is null or lead.last_reply_checked_at < stamps.checked_at)
    order by lead.id
    for update of lead
  )
  update public.leads as lead
  set last_reply_checked_at = locked.checked_at
  from locked
  where lead.id = locked.id;
$$;

revoke all on function public.oos_record_reply_checks(uuid[], timestamptz[]) from public, anon, authenticated;
grant execute on function public.oos_record_reply_checks(uuid[], timestamptz[]) to service_role;

commit;
