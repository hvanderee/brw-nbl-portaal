-- ============================================================================
-- Nieuws / mededelingen-module
-- ============================================================================

-- 1) Twee nieuwe kwalificaties op leden (doelgroepen voor nieuws + zichtbaar in ledenbeheer).
alter table public.leden
  add column if not exists oefenleider   boolean not null default false,
  add column if not exists wedstrijdploeg boolean not null default false;

-- 2) Apart recht "mag de nieuwsmodule beheren" op het account. Een beheerder mag altijd;
--    dit recht geeft iemand (de ploegchef) alléén nieuws-beheer, zonder verder beheerder te zijn.
alter table public.profielen
  add column if not exists nieuws_beheer boolean not null default false;

-- Ploegchef Hans-Willem Maasdam enkel nieuws-beheer geven. Werkt zodra zijn account bestaat;
-- is zijn account er nog niet, draai deze regel opnieuw nadat hij is uitgenodigd/ingelogd.
update public.profielen set nieuws_beheer = true where naam ilike '%maasdam%';

-- 3) De berichten zelf.
create table if not exists public.mededelingen (
  id           bigint generated always as identity primary key,
  titel        text not null,
  inhoud       text not null,
  doelgroep    text[] not null default '{iedereen}',  -- kwalificatie-keys, of 'iedereen'
  belangrijk   boolean not null default false,
  gepind       boolean not null default false,
  auteur_id    uuid,
  auteur_naam  text,
  aangemaakt_op timestamptz not null default now(),
  bewerkt_op    timestamptz not null default now()
);

alter table public.mededelingen enable row level security;
-- Lezen mag voor elk ingelogd lid (de doelgroep-filtering gebeurt in de app). Schrijven loopt via
-- de ploeg-beheer edge function (service-role), dus geen insert/update/delete-policy nodig.
drop policy if exists "mededelingen_select" on public.mededelingen;
create policy "mededelingen_select" on public.mededelingen
  for select to authenticated using (true);

-- 4) Lees-status per lid (voor de telbadge "ongelezen"). Elk lid beheert alleen zijn eigen regels.
create table if not exists public.mededeling_gelezen (
  mededeling_id bigint not null references public.mededelingen(id) on delete cascade,
  user_id       uuid   not null,
  gelezen_op    timestamptz not null default now(),
  primary key (mededeling_id, user_id)
);

alter table public.mededeling_gelezen enable row level security;
drop policy if exists "gelezen_select" on public.mededeling_gelezen;
drop policy if exists "gelezen_insert" on public.mededeling_gelezen;
drop policy if exists "gelezen_delete" on public.mededeling_gelezen;
create policy "gelezen_select" on public.mededeling_gelezen
  for select to authenticated using (user_id = auth.uid());
create policy "gelezen_insert" on public.mededeling_gelezen
  for insert to authenticated with check (user_id = auth.uid());
create policy "gelezen_delete" on public.mededeling_gelezen
  for delete to authenticated using (user_id = auth.uid());
