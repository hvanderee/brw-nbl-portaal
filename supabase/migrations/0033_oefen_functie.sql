-- ============================================================================
-- Oefen-indeling: splits de PLOEGPOSITIE (functie) van de gecrediteerde ROL.
-- Zo kan iemand op de bevelvoerdersplek staan maar meetellen als pompbediener
-- (bijv. een pompbediener die invalt, of een lid in opleiding).
--   functie : 'bv' | 'cp' | '1' | '2' | '3' | '4'   (plek in de ploeg → weergave)
--   rol     : 'bevelvoerder' | 'chauffeur' | 'manschap'  (telt mee voor → punten)
-- Bestaande regels: functie afgeleid van rol/positie.
-- ============================================================================
alter table public.oefen_indeling add column if not exists functie text;
update public.oefen_indeling
  set functie = case rol when 'bevelvoerder' then 'bv' when 'chauffeur' then 'cp' else positie::text end
  where functie is null;
