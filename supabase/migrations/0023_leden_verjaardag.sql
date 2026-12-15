-- Verjaardag per lid: alleen dag + maand (geen geboortejaar). Voedt de verjaardagen-widget op
-- Overzicht en de verjaardagspush (00:01 aan de jarige, 07:00 aan iedereen). Schrijven gebeurt
-- via Ledenbeheer (bestaand update-recht op leden); lezen mag elke ingelogde gebruiker (bestaande
-- select-policy op leden).
alter table public.leden add column if not exists geboortedag   smallint;
alter table public.leden add column if not exists geboortemaand smallint;

alter table public.leden drop constraint if exists leden_geboortedag_chk;
alter table public.leden add  constraint leden_geboortedag_chk
  check (geboortedag is null or (geboortedag between 1 and 31));

alter table public.leden drop constraint if exists leden_geboortemaand_chk;
alter table public.leden add  constraint leden_geboortemaand_chk
  check (geboortemaand is null or (geboortemaand between 1 and 12));
