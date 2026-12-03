-- Eenmalige prefill van de verjaardagen (dag + maand) uit de WhatsApp-groepslijst.
-- Zet alleen waar de ledennaam exact (hoofdletterongevoelig) matcht; geen match => niets gewijzigd
-- (dus geen risico op verkeerde toewijzing). Draai NA migratie 0023. Controleer daarna de
-- ongematchte namen met de query onderaan en vul die handmatig in Ledenbeheer aan.
update public.leden l
set geboortedag = v.d, geboortemaand = v.m
from (values
  ('kees boender',          4,  1),
  ('bartjan beyer',         8,  1),
  ('hans-willem maasdam',  13,  2),
  ('marco vrauwdeunt',     13,  2),
  ('bas wander',            9,  3),
  ('joost de haan',         9,  3),
  ('gerco snoep',          20,  3),
  ('joelle wander',         8,  5),
  ('izaak nobel',          26,  5),
  ('frank vliem',           3,  6),
  ('lars van de erve',      6,  6),
  ('johan snoep',          14,  7),
  ('daniel boender',       16,  7),
  ('richard van helden',   24,  7),
  ('david van den berg',   14,  8),
  ('leen de hoog',          7, 10),
  ('henri van de ree',      2, 11),
  ('sanne klijnsmit',       3, 11),
  ('henk de bruin',        15, 11),
  ('arjan kraak',          11, 12)
) as v(naam, d, m)
where lower(btrim(l.naam)) = v.naam
   or lower(btrim(translate(l.naam,'ëéêèäáâàïíîìöóôòüúûù','eeeeaaaaiiiioooouuuu'))) = v.naam;

-- Welke namen uit de lijst zijn NIET gematcht (controleer spelling in Ledenbeheer):
-- with lijst(naam) as (values ('kees boender'),('bartjan beyer'),('hans-willem maasdam'),
--   ('marco vrauwdeunt'),('bas wander'),('joost de haan'),('gerco snoep'),('joelle wander'),
--   ('izaak nobel'),('frank vliem'),('lars van de erve'),('johan snoep'),('daniel boender'),
--   ('richard van helden'),('david van den berg'),('leen de hoog'),('henri van de ree'),
--   ('sanne klijnsmit'),('henk de bruin'),('arjan kraak'))
-- select l.naam from lijst
--   left join public.leden l on lower(btrim(l.naam)) = lijst.naam where l.naam is null ... ;

-- Wie heeft (nog) geen verjaardag ingevuld:
-- select naam from public.leden where actief is not false and (geboortedag is null or geboortemaand is null) order by naam;
