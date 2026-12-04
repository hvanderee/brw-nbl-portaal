-- ============================================================================
-- Nieuws-bijlage: naast foto's ook pdf's
-- ============================================================================
-- afbeelding_url blijft de URL van de bijlage (data-URL voor een verkleinde foto, Storage-URL voor
-- een pdf). bijlage_type ('image' / 'pdf') en bijlage_naam beschrijven de bijlage voor de weergave.
alter table public.mededelingen
  add column if not exists bijlage_type text,
  add column if not exists bijlage_naam text;

-- Publieke Storage-bucket voor bijlagen (pdf's). Iedereen mag lezen; alleen ingelogde leden uploaden.
insert into storage.buckets (id, name, public) values ('bijlagen', 'bijlagen', true)
  on conflict (id) do nothing;

drop policy if exists "bijlagen_read" on storage.objects;
create policy "bijlagen_read" on storage.objects
  for select using (bucket_id = 'bijlagen');

drop policy if exists "bijlagen_insert" on storage.objects;
create policy "bijlagen_insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'bijlagen');
