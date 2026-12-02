-- Nieuws-schrijfrecht als kwalificatie op het lid (beheerbaar in ledenbeheer, net als de andere
-- kwalificaties). Vervangt het losse profielen.nieuws_beheer-recht; de aggregatie/edge function
-- leest voortaan leden.nieuwsbeheer (gekoppeld op e-mail).
alter table public.leden
  add column if not exists nieuwsbeheer boolean not null default false;

-- Bestaand recht overnemen: iedereen die nu profielen.nieuws_beheer=true had, krijgt de kwalificatie
-- (koppeling op e-mail via auth.users). Zo gaat het recht van Hans-Willem niet verloren.
update public.leden l
set nieuwsbeheer = true
from public.profielen p
join auth.users u on u.id = p.id
where p.nieuws_beheer = true
  and lower(l.email) = lower(u.email);

-- Voor de zekerheid ook direct op naam (mocht de e-mailkoppeling nog niet rond zijn).
update public.leden set nieuwsbeheer = true where naam ilike '%maasdam%';
