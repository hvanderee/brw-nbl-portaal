-- ============================================================================
-- Wedstrijd-beheerrecht als kwalificatie op het lid
-- ============================================================================
-- Net als 'nieuwsbeheer' (zie 0019): een los recht waarmee iemand wél wedstrijden
-- en ploegindelingen mag toevoegen/bewerken, zonder verder volledig beheerder te zijn.
-- Beheerbaar in Ledenbeheer (de kwalificatie staat in js/config.js -> KWALS).

-- 1) Kwalificatie op het lid.
alter table public.leden
  add column if not exists wedstrijdbeheer boolean not null default false;

-- 2) Helper: mag wedstrijden beheren = beheerder OF kwalificatie 'wedstrijdbeheer'
--    op het eigen lid (gekoppeld op e-mail via auth.users). SECURITY DEFINER zodat
--    de policy auth.users en leden mag lezen.
create or replace function public.mag_wedstrijden_beheren() returns boolean
language sql security definer stable
set search_path = public
as $func$
  select public.is_beheerder() or exists (
    select 1
    from public.leden l
    join auth.users u on lower(u.email) = lower(l.email)
    where u.id = auth.uid() and l.wedstrijdbeheer = true
  );
$func$;

-- 3) Schrijfrecht op wedstrijden: beheerder OF wedstrijdbeheer. Lezen blijft voor iedereen.
drop policy if exists "wedstrijden_write" on public.wedstrijden;
create policy "wedstrijden_write" on public.wedstrijden
  for all to authenticated
  using (public.mag_wedstrijden_beheren())
  with check (public.mag_wedstrijden_beheren());

-- 4) Izaak Nobel het recht geven.
update public.leden set wedstrijdbeheer = true where naam ilike '%nobel%';
