-- Push-abonnementen: per apparaat/lid één rij. De browser levert een endpoint + sleutels (p256dh/auth).
-- Elk lid beheert alleen zijn eigen abonnementen; de edge function (service-role) leest ze om te sturen.
create table if not exists public.push_abonnement (
  id            bigint generated always as identity primary key,
  user_id       uuid not null,
  endpoint      text not null unique,
  p256dh        text not null,
  auth          text not null,
  user_agent    text,
  aangemaakt_op timestamptz not null default now()
);
create index if not exists push_abonnement_user_idx on public.push_abonnement (user_id);

alter table public.push_abonnement enable row level security;
drop policy if exists "push_select" on public.push_abonnement;
drop policy if exists "push_insert" on public.push_abonnement;
drop policy if exists "push_delete" on public.push_abonnement;
create policy "push_select" on public.push_abonnement
  for select to authenticated using (user_id = auth.uid());
create policy "push_insert" on public.push_abonnement
  for insert to authenticated with check (user_id = auth.uid());
create policy "push_delete" on public.push_abonnement
  for delete to authenticated using (user_id = auth.uid());
