-- bezoekers.sql — eigen, privacyvriendelijke bezoekersteller voor het inlogscherm. Uitvoeren in Supabase: SQL Editor.
--
-- Wat er wordt bewaard:
--   bezoeken_dag : per dag alleen een AANTAL unieke bezoekers. Dit blijft staan.
--   bezoeken     : per dag een hash (SHA-256 van dag + IP-adres + browsertype + geheim zout) om dezelfde bezoeker op
--                  dezelfde dag maar één keer te tellen. Het IP-adres zelf wordt nooit bewaard, de hash wisselt elke dag,
--                  en rijen ouder dan 2 dagen worden bij elke registratie verwijderd. Er zijn dus geen cookies en geen
--                  langlopende identifiers.
-- Alleen de Edge Function `toegang` (service role) schrijft en leest; vanuit de browser kan niemand erbij.

create table if not exists public.bezoeken_dag (
  dag       date primary key,
  bezoekers integer not null default 0
);

create table if not exists public.bezoeken (
  dag      date not null,
  bezoeker text not null,
  primary key (dag, bezoeker)
);

alter table public.bezoeken_dag enable row level security;
alter table public.bezoeken     enable row level security;
revoke all on table public.bezoeken_dag from anon, authenticated;
revoke all on table public.bezoeken     from anon, authenticated;
-- De Edge Function (service-role) leest alleen de dagtotalen; schrijven gaat via de functie registreer_bezoek hieronder.
grant select on table public.bezoeken_dag to service_role;

-- Telt een bezoeker (één keer per dag), met een bovengrens per dag tegen opvulling van de tabel. Geeft true als hij nieuw was.
create or replace function public.registreer_bezoek(p_dag date, p_bezoeker text, p_max integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  nieuw boolean;
begin
  if p_bezoeker is null or length(p_bezoeker) < 16 then return false; end if;

  -- Hashes van eerdere dagen zijn niet meer nodig: alleen de dagtotalen blijven bewaard.
  delete from public.bezoeken where dag < p_dag - 2;

  if coalesce((select bezoekers from public.bezoeken_dag where dag = p_dag), 0) >= p_max then return false; end if;

  with ins as (
    insert into public.bezoeken (dag, bezoeker) values (p_dag, p_bezoeker)
    on conflict do nothing
    returning 1
  )
  select count(*) > 0 into nieuw from ins;

  if nieuw then
    insert into public.bezoeken_dag (dag, bezoekers) values (p_dag, 1)
    on conflict (dag) do update set bezoekers = public.bezoeken_dag.bezoekers + 1;
  end if;
  return nieuw;
end;
$$;

revoke all on function public.registreer_bezoek(date, text, integer) from public, anon, authenticated;
grant execute on function public.registreer_bezoek(date, text, integer) to service_role;

-- Controle: beide tabellen RLS aan en 0 policies; de functie is alleen voor service_role uitvoerbaar.
select c.relname, c.relrowsecurity as rls_aan,
       (select count(*) from pg_policies p where p.tablename = c.relname) as policies
from pg_class c where c.oid in ('public.bezoeken'::regclass, 'public.bezoeken_dag'::regclass);
select has_function_privilege('anon', 'public.registreer_bezoek(date,text,integer)', 'execute') as anon_mag,
       has_function_privilege('authenticated', 'public.registreer_bezoek(date,text,integer)', 'execute') as ingelogd_mag,
       has_function_privilege('service_role', 'public.registreer_bezoek(date,text,integer)', 'execute') as functie_mag;
