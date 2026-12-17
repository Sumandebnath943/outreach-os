-- Arc reliability upgrade: persisted auto/approval send mode, chat sessions/delete, and repeat-send override.
alter table public.arc_profile
  alter column resume_path drop not null,
  alter column resume_name drop not null;

alter table public.arc_profile
  add column if not exists send_mode text not null default 'auto';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'arc_profile_send_mode_check'
      and conrelid = 'public.arc_profile'::regclass
  ) then
    alter table public.arc_profile
      add constraint arc_profile_send_mode_check check (send_mode in ('auto', 'approval'));
  end if;
end;
$$;

create table if not exists public.arc_sessions (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('web', 'telegram')),
  title text not null default 'New chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists arc_sessions_channel_active
  on public.arc_sessions (channel, updated_at desc) where deleted_at is null;

alter table public.arc_sessions enable row level security;
revoke all on public.arc_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.arc_sessions to service_role;

alter table public.arc_turns
  add column if not exists session_id uuid references public.arc_sessions(id) on delete set null,
  add column if not exists archived_at timestamptz;

create index if not exists arc_turns_channel_session_recent
  on public.arc_turns (channel, session_id, created_at desc) where archived_at is null;

create index if not exists arc_sends_recipient_recent on public.arc_sends (recipient, created_at desc);

drop function if exists public.arc_claim_send(uuid,text,text,text,text,timestamptz,integer,integer);
drop function if exists public.arc_claim_send(uuid,text,text,text,text,timestamptz,integer,integer,boolean);

create function public.arc_claim_send(
  turn_id uuid, target text, title text, filename text, message_id text,
  day_start timestamptz, arc_limit integer, mailbox_limit integer,
  allow_recent boolean default false
) returns text language plpgsql set search_path = '' as $$
declare
  used integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(860173);
  if exists (select 1 from public.arc_sends where id = turn_id) then return 'duplicate'; end if;
  if exists (select 1 from public.suppressed_addresses where email = target) then return 'blocked'; end if;
  if exists (
    select 1 from public.leads where lower(email) = target and deleted_at is null and (
      email_check_status = 'BLOCKED' or sub_stage = 'BOUNCED' or
      funnel_stage in ('LEAD_QUEUED', 'OUTREACH_ACTIVE', 'WARM_ENGAGED') or
      (funnel_stage = 'CLOSED_ARCHIVE' and sub_stage = 'GHOSTED' and (archived_at is null or archived_at >= now() - interval '30 days'))
    )
  ) then return 'campaign'; end if;
  if exists (
    select 1 from public.arc_sends where recipient = target and state in ('sending', 'unknown')
  ) then return 'inflight'; end if;
  if not coalesce(allow_recent, false) and exists (
    select 1 from public.arc_sends where recipient = target and state <> 'failed' and created_at >= now() - interval '24 hours'
  ) then return 'recent'; end if;
  select count(*) into used from public.arc_sends where state <> 'failed' and created_at >= day_start;
  if used >= arc_limit then return 'arc_limit'; end if;
  if used + (select count(*) from public.email_logs where status in ('SENT', 'BOUNCED') and sent_at >= day_start) >= mailbox_limit then
    return 'mailbox_limit';
  end if;
  insert into public.arc_sends(id, recipient, subject, attachment, rfc_id, state)
    values (turn_id, target, title, filename, message_id, 'sending');
  return 'claimed';
end;
$$;

revoke all on function public.arc_claim_send(uuid,text,text,text,text,timestamptz,integer,integer,boolean) from public, anon, authenticated;
grant execute on function public.arc_claim_send(uuid,text,text,text,text,timestamptz,integer,integer,boolean) to service_role;
