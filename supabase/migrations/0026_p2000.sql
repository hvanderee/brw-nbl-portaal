-- ============================================================================
-- P2000-koppeling: alarmering-log, capcode-config, live lichtkrant
-- ============================================================================
-- Bron: Dashpatch P2000-API (sleutel staat server-side in p2000_config).
-- De poller en live-proxy draaien als acties in edge function ploeg_beheer:
--   action 'p2000_poll'  -> pg_cron (elke minuut): logt meldingen + push bij uitruk.
--   action 'p2000_live'  -> publiek (lichtkrant): laatste melding per scope, gecachet.

-- Ruwe log van alle ontvangen meldingen op onze capcodes.
create table if not exists public.p2000_meldingen (
  id            bigint generated always as identity primary key,
  dashpatch_id  bigint unique,                 -- dedup op bronmelding
  incident_id   bigint,                        -- Dashpatch-incident (groepering)
  capcode       text not null,
  bericht       text,
  flex_bericht  text,
  prioriteit    int,
  dienst        text,
  ontvangen_op  timestamptz,
  plaats        text,
  ruw           jsonb,
  aangemaakt_op timestamptz not null default now()
);
create index if not exists p2000_meldingen_incident_idx on public.p2000_meldingen(incident_id);
create index if not exists p2000_meldingen_ontv_idx on public.p2000_meldingen(ontvangen_op desc);

-- Capcodes die we volgen; 'maakt_uitruk' bepaalt of een melding een uitruk-push geeft.
create table if not exists public.p2000_capcodes (
  capcode       text primary key,
  omschrijving  text,
  maakt_uitruk  boolean not null default false,
  actief        boolean not null default true,
  aangemaakt_op timestamptz not null default now()
);
insert into public.p2000_capcodes (capcode, omschrijving, maakt_uitruk) values
  ('001404418','Nieuw-Beijerland Korpsalarm', true),
  ('001404408','Nieuw-Beijerland Kazernetechniek', false),
  ('001404415','Bevelvoerder van Dienst Brandweer Nieuw-Beijerland', false),
  ('001404413','Verkenningseenheid Brandweer Nieuw-Beijerland', false)
on conflict (capcode) do nothing;

-- Server-side config (Dashpatch-sleutel). RLS aan, geen policy -> alleen service-role leest.
create table if not exists public.p2000_config (
  id int primary key default 1,
  dashpatch_key text,
  constraint p2000_config_een check (id = 1)
);

-- Cache voor de publieke lichtkrant (bron-quota sparen bij meerdere kijkers).
create table if not exists public.p2000_live_cache (
  scope text primary key,
  payload jsonb,
  ts timestamptz
);

-- RLS
alter table public.p2000_meldingen enable row level security;
alter table public.p2000_capcodes enable row level security;
alter table public.p2000_config enable row level security;
alter table public.p2000_live_cache enable row level security;
revoke all on public.p2000_config from anon, authenticated;

drop policy if exists "p2000_meldingen_select" on public.p2000_meldingen;
create policy "p2000_meldingen_select" on public.p2000_meldingen for select to authenticated using (true);
drop policy if exists "p2000_capcodes_select" on public.p2000_capcodes;
create policy "p2000_capcodes_select" on public.p2000_capcodes for select to authenticated using (true);
drop policy if exists "p2000_capcodes_write" on public.p2000_capcodes;
create policy "p2000_capcodes_write" on public.p2000_capcodes for all to authenticated
  using (public.is_beheerder()) with check (public.is_beheerder());

-- Lichtkrant-scopes gebruiken regionale meldtafel-capcodes (in de edge function):
--   zhz -> 001403003 (Brandweer Zuid-Holland Zuid)
--   rr  -> 001400999 (Brandweer Rotterdam-Rijnmond, incl. ZHZ)
--   nbl -> eigen post-capcodes uit p2000_capcodes
