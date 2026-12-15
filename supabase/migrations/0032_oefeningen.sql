-- ============================================================================
-- Oefeningen: registratie van de ploegindeling per oefenavond, als basis voor de
-- beurtvolgorde per rol (wie deed een rol het langst geleden / nog nooit).
--  - vorm 'elementair' = geoefend zonder inzetvorm → geen indeling.
--  - vorm 'inzet'      = 1 of 2 inzetten; per inzet een rijtje in oefen_indeling.
--  - rollen: 'bevelvoerder', 'chauffeur' (TS), 'manschap' (Nr. 1-4, gezamenlijke beurt).
-- Schrijven mag de beheerder of een lid met de kwalificatie 'oefenleider'.
-- ============================================================================
create table if not exists public.oefeningen (
  id            bigint generated always as identity primary key,
  datum         date not null,
  vorm          text not null default 'inzet',   -- 'inzet' | 'elementair'
  opmerking     text,
  door_naam     text,
  aangemaakt_op timestamptz not null default now()
);
create unique index if not exists oefeningen_datum_uniek on public.oefeningen(datum);

create table if not exists public.oefen_indeling (
  id            bigint generated always as identity primary key,
  oefening_id   bigint not null references public.oefeningen(id) on delete cascade,
  inzet         smallint not null default 1,     -- 1 of 2
  rol           text not null,                   -- 'bevelvoerder' | 'chauffeur' | 'manschap'
  positie       smallint,                        -- manschap: 1..4; anders null
  lid_id        bigint not null,
  aangemaakt_op timestamptz not null default now()
);
create index if not exists oefen_indeling_oefening on public.oefen_indeling(oefening_id);
create index if not exists oefen_indeling_lid on public.oefen_indeling(lid_id);
create index if not exists oefen_indeling_rol on public.oefen_indeling(rol);

alter table public.oefeningen enable row level security;
alter table public.oefen_indeling enable row level security;

-- Lezen: elk ingelogd lid.
drop policy if exists "oef_select" on public.oefeningen;
create policy "oef_select" on public.oefeningen for select to authenticated using (true);
drop policy if exists "oefind_select" on public.oefen_indeling;
create policy "oefind_select" on public.oefen_indeling for select to authenticated using (true);

-- Schrijven: beheerder, of een lid met de kwalificatie 'oefenleider' (gekoppeld op e-mail).
drop policy if exists "oef_write" on public.oefeningen;
create policy "oef_write" on public.oefeningen for all to authenticated
  using (exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder')
      or exists (select 1 from public.leden l where lower(l.email) = lower(auth.jwt() ->> 'email') and l.oefenleider = true))
  with check (exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder')
      or exists (select 1 from public.leden l where lower(l.email) = lower(auth.jwt() ->> 'email') and l.oefenleider = true));

drop policy if exists "oefind_write" on public.oefen_indeling;
create policy "oefind_write" on public.oefen_indeling for all to authenticated
  using (exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder')
      or exists (select 1 from public.leden l where lower(l.email) = lower(auth.jwt() ->> 'email') and l.oefenleider = true))
  with check (exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder')
      or exists (select 1 from public.leden l where lower(l.email) = lower(auth.jwt() ->> 'email') and l.oefenleider = true));
