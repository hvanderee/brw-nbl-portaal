-- Doorlopende log van buitendienst-momenten per functie: hoeveel minuten per dag de post onder het
-- MINIMUM zat (1 bevelvoerder, 1 chauffeur, 2 manschappen). Een pg_cron-job leest elke 5 minuten de
-- actuele bezetting (tabel `bezetting`, veld functies.beschikbaar vs functies.nodig) en telt per functie
-- 5 minuten bij als die onder het minimum zit. Niet beperkt tot een jaar: de log bouwt continu op zodat
-- de opleidingsbehoefte-widget zich met echte historie vult. Zie 0023 voor de cron-job.
create table if not exists public.buitendienst_log (
  datum              date not null,
  functie            text not null,
  minuten_onder_min  int  not null default 0,   -- minuten dat deze functie onder het minimum zat
  minuten_gemeten    int  not null default 0,   -- minuten waarover gemeten is (teller loopt per 5 min op)
  bijgewerkt_op      timestamptz not null default now(),
  primary key (datum, functie)
);

alter table public.buitendienst_log enable row level security;
drop policy if exists "buitendienst_select" on public.buitendienst_log;
-- Alleen lezen voor ingelogde leden; schrijven gaat uitsluitend via de cron-job (service_role/postgres).
create policy "buitendienst_select" on public.buitendienst_log
  for select to authenticated using (true);
