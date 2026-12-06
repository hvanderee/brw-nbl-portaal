-- pg_cron-job die elke 5 minuten de actuele bezetting leest en per functie de buitendienst-minuten
-- bijwerkt in buitendienst_log. "Onder minimum" = bevelvoerder < 1, chauffeur < 1, manschap < 4.
-- Manschap: eigen ondergrens van 4 (iedereen telt in Pre-Com als manschap, ook bev/chf), niet Pre-Com's 'nodig' 2.
-- Alleen loggen als de bezetting-data vers is (edge function draait ook elke 5 min), anders zou een
-- vastgelopen bron blijven doortellen. Draai dit ÉÉN keer in de SQL Editor na migratie 0022.
create extension if not exists pg_cron;

select cron.unschedule('buitendienst-log-elke-5-min')
where exists (select 1 from cron.job where jobname = 'buitendienst-log-elke-5-min');

select cron.schedule(
  'buitendienst-log-elke-5-min',
  '*/5 * * * *',
  $$
  insert into public.buitendienst_log (datum, functie, minuten_onder_min, minuten_gemeten, bijgewerkt_op)
  select
    (now() at time zone 'Europe/Amsterdam')::date,
    f->>'label',
    case when (f->>'beschikbaar')::int < (case when f->>'label' = 'Manschap' then 4 else (f->>'nodig')::int end) then 5 else 0 end,
    5,
    now()
  from public.bezetting b, jsonb_array_elements(b.data->'functies') f
  where b.id = 1
    and b.updated_at > now() - interval '15 minutes'      -- alleen verse bron tellen
    and f->>'label' in ('Bevelvoerder','Chauffeur TS','Manschap')
  on conflict (datum, functie) do update set
    minuten_onder_min = public.buitendienst_log.minuten_onder_min + excluded.minuten_onder_min,
    minuten_gemeten   = public.buitendienst_log.minuten_gemeten   + excluded.minuten_gemeten,
    bijgewerkt_op     = now();
  $$
);

-- Controleren:  select * from cron.job where jobname = 'buitendienst-log-elke-5-min';
-- Bekijken:     select * from public.buitendienst_log order by datum desc, functie;
