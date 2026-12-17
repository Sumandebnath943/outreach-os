-- Arc is additive. Existing worker tables, functions and cron jobs keep their behavior.
create table public.arc_turns (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('web', 'telegram')),
  request_key text not null,
  message text not null,
  reply jsonb,
  pending jsonb,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (channel, request_key)
);
create index arc_turns_channel_recent on public.arc_turns (channel, created_at desc);

create table public.arc_profile (
  id integer primary key check (id = 1),
  resume_path text not null,
  resume_name text not null
);

create table public.arc_sends (
  id uuid primary key references public.arc_turns(id) on delete restrict,
  recipient text not null,
  subject text not null,
  attachment text,
  rfc_id text not null unique,
  gmail_id text,
  gmail_thread text,
  state text not null check (state in ('sending', 'unknown', 'sent', 'replied', 'bounced', 'failed')),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  checked_at timestamptz
);
create index arc_sends_recent on public.arc_sends (created_at desc);

alter table public.arc_turns enable row level security;
alter table public.arc_profile enable row level security;
alter table public.arc_sends enable row level security;
revoke all on public.arc_turns, public.arc_profile, public.arc_sends from public, anon, authenticated;
grant select, insert, update, delete on public.arc_turns, public.arc_profile, public.arc_sends to service_role;

-- Claim once and serialize Arc's own sender budget. The campaign worker retains its own cap.
create function public.arc_claim_send(
  turn_id uuid, target text, title text, filename text, message_id text,
  day_start timestamptz, arc_limit integer, mailbox_limit integer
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
    select 1 from public.arc_sends where recipient = target and (
      state in ('sending', 'unknown') or (state <> 'failed' and created_at >= now() - interval '24 hours')
    )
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
revoke all on function public.arc_claim_send(uuid,text,text,text,text,timestamptz,integer,integer) from public, anon, authenticated;
grant execute on function public.arc_claim_send(uuid,text,text,text,text,timestamptz,integer,integer) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('arc-private', 'arc-private', false, 8388608, array['application/pdf','image/jpeg','image/png']);
