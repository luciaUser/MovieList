-- MoviePlot: Empfehlungen zwischen Freunden (Inbox)
-- Einmal im Supabase SQL Editor ausführen. Kann gefahrlos mehrmals laufen.

create table if not exists public.recommendations (
  id uuid primary key default gen_random_uuid(),
  sender uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  recipient uuid not null references public.profiles (id) on delete cascade,
  film_id text not null references public.films (id) on delete cascade,
  message text check (message is null or char_length(message) <= 500),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint recommendations_not_self check (sender <> recipient)
);

create index if not exists recommendations_recipient_idx
  on public.recommendations (recipient, created_at desc);

alter table public.recommendations enable row level security;

drop policy if exists recommendations_select on public.recommendations;
create policy recommendations_select on public.recommendations
  for select to authenticated
  using (auth.uid() = recipient or auth.uid() = sender);

-- nur an Freunde (gegenseitig folgen)
drop policy if exists recommendations_insert on public.recommendations;
create policy recommendations_insert on public.recommendations
  for insert to authenticated
  with check (auth.uid() = sender and public.mutual(sender, recipient));

-- Empfänger darf nur «gelesen» setzen
drop policy if exists recommendations_update on public.recommendations;
create policy recommendations_update on public.recommendations
  for update to authenticated
  using (auth.uid() = recipient)
  with check (auth.uid() = recipient);

drop policy if exists recommendations_delete on public.recommendations;
create policy recommendations_delete on public.recommendations
  for delete to authenticated
  using (auth.uid() = recipient or auth.uid() = sender);

revoke all on public.recommendations from public, anon;
grant select, insert, delete on public.recommendations to authenticated;
grant update (read_at) on public.recommendations to authenticated;
