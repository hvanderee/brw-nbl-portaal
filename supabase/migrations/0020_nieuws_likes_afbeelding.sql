-- ============================================================================
-- Nieuws: likes (hartje), afbeelding bij een bericht, en auteur-naam opschonen
-- ============================================================================

-- 1) Afbeelding bij een bericht (als data-URL opgeslagen; de composer verkleint 'm client-side).
alter table public.mededelingen
  add column if not exists afbeelding_url text;

-- 2) Likes: één regel per (bericht, lid). Iedereen mag het aantal zien; je beheert alleen je eigen like.
create table if not exists public.mededeling_like (
  mededeling_id bigint not null references public.mededelingen(id) on delete cascade,
  user_id       uuid   not null,
  gezet_op      timestamptz not null default now(),
  primary key (mededeling_id, user_id)
);

alter table public.mededeling_like enable row level security;
drop policy if exists "like_select" on public.mededeling_like;
drop policy if exists "like_insert" on public.mededeling_like;
drop policy if exists "like_delete" on public.mededeling_like;
create policy "like_select" on public.mededeling_like
  for select to authenticated using (true);
create policy "like_insert" on public.mededeling_like
  for insert to authenticated with check (user_id = auth.uid());
create policy "like_delete" on public.mededeling_like
  for delete to authenticated using (user_id = auth.uid());

-- 3) Bestaande auteur-namen opschonen: zet de echte naam uit ledenbeheer (gekoppeld via e-mail),
--    zodat berichten van iedereen hun naam tonen i.p.v. een e-mailadres.
update public.mededelingen md
set auteur_naam = l.naam
from auth.users u
join public.leden l on lower(l.email) = lower(u.email)
where md.auteur_id = u.id
  and l.naam is not null and l.naam <> '';
