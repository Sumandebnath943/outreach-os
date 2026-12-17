-- Arc funnel integration: track Arc professional sends inside OutreachOS pipeline with tailored same-thread follow-ups.
alter table public.leads
  add column if not exists lead_source text not null default 'CAMPAIGN',
  add column if not exists arc_followup_nudged_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'leads_lead_source_check'
      and conrelid = 'public.leads'::regclass
  ) then
    alter table public.leads
      add constraint leads_lead_source_check check (lead_source in ('CAMPAIGN', 'ARC'));
  end if;
end;
$$;

create index if not exists leads_arc_active
  on public.leads (lead_source, funnel_stage, next_touch_due_at)
  where deleted_at is null and lead_source = 'ARC';

alter table public.arc_sends
  add column if not exists lead_id uuid references public.leads(id) on delete set null;

-- Update arc_claim_send: keep blocking active CAMPAIGN leads so Arc never collides with cold sequences,
-- while allowing Arc to send same-thread follow-ups to its own ARC-sourced leads.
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
      (
        coalesce(lead_source, 'CAMPAIGN') <> 'ARC' and (
          funnel_stage in ('LEAD_QUEUED', 'OUTREACH_ACTIVE', 'WARM_ENGAGED') or
          (funnel_stage = 'CLOSED_ARCHIVE' and sub_stage = 'GHOSTED' and (archived_at is null or archived_at >= now() - interval '30 days'))
        )
      )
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
