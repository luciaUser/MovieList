-- MoviePlot: eigene Addons pro Nutzer (Streams-Tab)
-- Einmal im Supabase SQL Editor ausführen. Kann gefahrlos mehrmals laufen.

create table if not exists public.user_addons (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  url text not null,
  manifest jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (user_id, url)
);

alter table public.user_addons drop constraint if exists user_addons_url_check;
alter table public.user_addons add constraint user_addons_url_check
  check (char_length(url) between 8 and 2000 and url ~* '^https?://');

alter table public.user_addons drop constraint if exists user_addons_manifest_size;
alter table public.user_addons add constraint user_addons_manifest_size
  check (pg_column_size(manifest) < 65536);

alter table public.user_addons enable row level security;

-- Jeder sieht und ändert nur seine eigenen Addons
drop policy if exists user_addons_own on public.user_addons;
create policy user_addons_own on public.user_addons
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.user_addons from public, anon;
grant select, insert, update, delete on public.user_addons to authenticated;
