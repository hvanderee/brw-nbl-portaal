-- ============================================================================
-- Concept-uitrukken uit P2000
-- ============================================================================
-- Bij een echte Nieuw-Beijerland-uitruk (korpsalarm-capcode) maakt de P2000-poller
-- (action 'p2000_poll' in edge function ploeg_beheer) automatisch een concept-regel
-- aan in uitruk_incidenten, gevuld uit de melding (tijd, plaats, meldingstekst, prio).
--
-- Deze concept-regel:
--   * telt NIET mee in de statistieken — de aggregatie (uitruk-aggregaten) slaat
--     rijen met concept = true over;
--   * wordt vanzelf overbodig zodra VP het echte incident levert: de bestaande
--     2-uurs-ontdubbeling in de aggregatie laat niets dubbeltellen;
--   * is ontdubbeld op het P2000-incident-id, zodat de poller (elke minuut) niet
--     telkens een nieuwe regel voor dezelfde uitruk aanmaakt.

alter table public.uitruk_incidenten
  add column if not exists concept            boolean not null default false,
  add column if not exists bron               text,
  add column if not exists p2000_incident_id  bigint;

-- Eén concept per P2000-incident (poller gebruikt upsert ... on conflict do nothing).
-- Gewone unieke index (niet partieel): NULL-waarden gelden als verschillend, dus de bestaande
-- handmatige rijen (p2000_incident_id IS NULL) blijven toegestaan, en on conflict werkt betrouwbaar.
create unique index if not exists uitruk_incidenten_p2000_uniek
  on public.uitruk_incidenten (p2000_incident_id);
