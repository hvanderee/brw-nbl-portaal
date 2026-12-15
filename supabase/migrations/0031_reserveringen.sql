-- ============================================================================
-- Kazerne/bar reserveren: leden schrijven zich zelf in, iedereen ziet of de
-- kazerne vrij is. Eén ruimte (hele kazerne incl. bar), directe reservering
-- zonder goedkeuring. Lezen = elk ingelogd lid; toevoegen/wijzigen/verwijderen
-- = de eigen reservering (beheerder mag alles).
-- ============================================================================
create table if not exists public.reserveringen (
  id          bigint generated always as identity primary key,
  datum       date not null,
  hele_dag    boolean not null default false,
  start_tijd  time,
  eind_tijd   time,
  doel        text not null,
  opmerking   text,
  door_id     uuid not null default auth.uid(),
  door_naam   text,
  aangemaakt_op timestamptz not null default now()
);
create index if not exists reserveringen_datum_idx on public.reserveringen(datum);

alter table public.reserveringen enable row level security;

drop policy if exists "res_select" on public.reserveringen;
create policy "res_select" on public.reserveringen
  for select to authenticated using (true);

drop policy if exists "res_insert" on public.reserveringen;
create policy "res_insert" on public.reserveringen
  for insert to authenticated with check (door_id = auth.uid());

drop policy if exists "res_update" on public.reserveringen;
create policy "res_update" on public.reserveringen
  for update to authenticated
  using (door_id = auth.uid() or exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder'))
  with check (door_id = auth.uid() or exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder'));

drop policy if exists "res_delete" on public.reserveringen;
create policy "res_delete" on public.reserveringen
  for delete to authenticated
  using (door_id = auth.uid() or exists (select 1 from public.profielen p where p.id = auth.uid() and p.rol = 'beheerder'));
