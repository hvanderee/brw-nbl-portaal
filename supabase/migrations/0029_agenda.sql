-- ============================================================================
-- Agenda-module: gestructureerde agendapunten met "In agenda zetten" (.ics)
-- ============================================================================
-- Vervangt het vrije-tekst "Agenda"-bericht door echte agendapunten. Per punt kan een lid het
-- event in de eigen agenda zetten via een .ics-link (werkt native op iOS en Android).
-- Beheer loopt via de ploeg-beheer edge function (acties agenda_save / agenda_del), met hetzelfde
-- recht als de nieuwsmodule (beheerder of nieuws-beheer).

create table if not exists public.agenda (
  id            bigint generated always as identity primary key,
  titel         text not null,
  start_op      timestamptz not null,
  eind_op       timestamptz,
  hele_dag      boolean not null default false,
  locatie       text,
  omschrijving  text,
  voorlopig     boolean not null default false,   -- datum nog niet vast (poll volgt)
  kandidaat     text,                             -- vrije tekst bij voorlopige data
  aangemaakt_op timestamptz not null default now(),
  bewerkt_op    timestamptz not null default now()
);
create index if not exists agenda_start_idx on public.agenda(start_op);

alter table public.agenda enable row level security;
-- Lezen mag voor elk ingelogd lid; schrijven loopt via de edge function (service-role).
drop policy if exists "agenda_select" on public.agenda;
create policy "agenda_select" on public.agenda for select to authenticated using (true);

-- Startset uit het huidige vastgemaakte agenda-bericht (beheerder kan ze aanpassen/aanvullen).
insert into public.agenda (titel, start_op, hele_dag, omschrijving, voorlopig, kandidaat) values
  ('Jaarvergadering',                   timestamptz '2027-01-16 00:00+01', true, 'Poll volgt op WhatsApp.', true,  '16, 23 of 30 januari 2027'),
  ('Organisatie jeugdbrandweerwedstrijd', timestamptz '2027-03-13 00:00+01', true, null, false, null),
  ('Nieuwe korpsfoto',                  timestamptz '2027-06-17 18:30+02', false, 'In bluspak en operationeel uniform.', false, null),
  ('Organisatie ABWC 112-wedstrijd',    timestamptz '2027-06-26 00:00+02', true, null, false, null),
  ('Jaarlijkse uitje',                  timestamptz '2027-07-10 00:00+02', true, 'Poll volgt op WhatsApp.', true,  '10 juli of 4 september 2027')
on conflict do nothing;
