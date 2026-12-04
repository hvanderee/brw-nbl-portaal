-- ============================================================================
-- Concept-uitrukken per capcode scheiden van de uitruk-push
-- ============================================================================
-- De VEB (Verkenningseenheid Brandweer, capcode 001404413 / roepnummer 18-5221) moet ook een
-- concept-uitruk aanmaken, maar GEEN "🚨 Uitruk"-push naar iedereen geven. Daarom een aparte vlag
-- 'maakt_concept' naast 'maakt_uitruk' (push). De poller gebruikt beide los van elkaar.
--   maakt_uitruk  -> push naar iedereen
--   maakt_concept -> concept-uitrukregel aanmaken

alter table public.p2000_capcodes
  add column if not exists maakt_concept boolean not null default false;

-- Korpsalarm (001404418 / 18-5231) en VEB (001404413 / 18-5221) maken allebei een concept-uitruk.
update public.p2000_capcodes set maakt_concept = true where capcode in ('001404418', '001404413');

-- Geen portal-push: de alarmering komt al via de pager en de PreCom-app. De "🚨 Uitruk"-push staat
-- daarom overal uit (ook voor het korpsalarm); de concept-uitruk wordt wél aangemaakt.
update public.p2000_capcodes set maakt_uitruk = false where capcode = '001404418';
