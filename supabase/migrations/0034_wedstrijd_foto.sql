-- ============================================================================
-- Ploegfoto per wedstrijd: link naar de (verkleinde) foto in de Storage-bucket 'bijlagen'.
-- Uploaden mag elk ingelogd lid (bestaande policy bijlagen_insert); het veld vullen kan
-- alleen wie wedstrijden mag bewerken (bestaande policies op public.wedstrijden).
-- ============================================================================
alter table public.wedstrijden add column if not exists foto_url text;
