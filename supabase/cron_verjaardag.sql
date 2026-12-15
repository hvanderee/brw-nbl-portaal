-- Verjaardagspush via pg_cron + pg_net. Roept de Edge Function `ploeg-beheer`
-- (action "verjaardag_push") aan met de service_role-sleutel als bearer; de function
-- autoriseert daarop en bepaalt zelf wie er vandaag jarig is (dag + maand, Amsterdamse tijd).
--
-- Twee momenten, beide Amsterdamse tijd en zomer-/wintertijd-veilig: de job draait elk uur,
-- maar de WHERE-gate laat 'm alleen vuren op het juiste Amsterdamse uur. Daardoor gaat elk
-- bericht precies één keer per dag af, ongeacht DST (de DST-wissel valt om 02:00/03:00,
-- nooit op uur 0 of 7).
--   00:01  -> de jarige zelf krijgt een felicitatie namens de ploeg      (moment "jarige")
--   07:00  -> iedereen krijgt het verzoek om de jarige te feliciteren     (moment "iedereen")
--
-- Vereist (eenmalig, al gedaan voor de bezetting-cron): de service_role-sleutel in Vault:
--   select vault.create_secret('<SERVICE_ROLE_KEY>', 'service_role_key');
-- Draai dit in de SQL Editor NADAT ploeg-beheer opnieuw is gedeployed.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 00:01 Amsterdam — felicitatie aan de jarige zelf.
select cron.unschedule('verjaardag-jarige-0001')
where exists (select 1 from cron.job where jobname = 'verjaardag-jarige-0001');

select cron.schedule(
  'verjaardag-jarige-0001',
  '1 * * * *',
  $$
  select net.http_post(
    url     := 'https://sxvzpusyxqxectkpavom.supabase.co/functions/v1/ploeg_beheer',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key')
    ),
    body    := jsonb_build_object('action','verjaardag_push','moment','jarige','secret','<CRON_SECRET>'),
    timeout_milliseconds := 120000
  )
  where extract(hour from (now() at time zone 'Europe/Amsterdam')) = 0;
  $$
);

-- 07:00 Amsterdam — iedereen vragen de jarige te feliciteren.
select cron.unschedule('verjaardag-iedereen-0700')
where exists (select 1 from cron.job where jobname = 'verjaardag-iedereen-0700');

select cron.schedule(
  'verjaardag-iedereen-0700',
  '0 * * * *',
  $$
  select net.http_post(
    url     := 'https://sxvzpusyxqxectkpavom.supabase.co/functions/v1/ploeg_beheer',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key')
    ),
    body    := jsonb_build_object('action','verjaardag_push','moment','iedereen','secret','<CRON_SECRET>'),
    timeout_milliseconds := 120000
  )
  where extract(hour from (now() at time zone 'Europe/Amsterdam')) = 7;
  $$
);

-- Controleren:  select jobname, schedule from cron.job where jobname like 'verjaardag%';
-- Loggen:       select * from cron.job_run_details order by start_time desc limit 10;
