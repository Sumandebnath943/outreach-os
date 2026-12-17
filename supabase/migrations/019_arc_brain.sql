-- Arc Brain & Memory layer: persistent owner-editable context and preferences for Arc.
create table if not exists public.arc_memory (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('identity', 'experience', 'projects', 'positioning', 'guardrails', 'note')),
  title text not null,
  content text not null,
  pinned boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists arc_memory_active
  on public.arc_memory (pinned desc, category, updated_at desc);

alter table public.arc_memory enable row level security;
revoke all on public.arc_memory from public, anon, authenticated;
grant select, insert, update, delete on public.arc_memory to service_role;
