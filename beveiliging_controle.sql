-- beveiliging_controle.sql — ALLEEN LEZEN. Verandert niets aan je database.
-- Plak in Supabase → SQL Editor → Run. Je krijgt één tabel met per regel een bevinding.
-- Kolom "oordeel": OK = in orde, LET OP = bekijken, FOUT = moet worden opgelost.
-- Stuur de uitkomst (of een schermafdruk) terug, dan leg ik per regel uit wat er moet gebeuren.

with
tabellen as (
  select c.oid, c.relname as tabel, c.relrowsecurity as rls, c.relforcerowsecurity as rls_ook_eigenaar
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
),
beleid as (
  select tablename as tabel, policyname as naam, cmd, roles::text as rollen,
         coalesce(qual, '') || ' ' || coalesce(with_check, '') as regel
  from pg_policies where schemaname = 'public'
),
anon_rechten as (
  select table_name as tabel, string_agg(privilege_type, ', ' order by privilege_type) as rechten
  from information_schema.role_table_grants
  where table_schema = 'public' and grantee in ('anon', 'PUBLIC')
  group by table_name
),
bevindingen as (
  -- 1. Tabel zonder Row Level Security: iedereen met de (openbare) anon-sleutel kan erbij als er rechten zijn.
  select 1 as volgorde, t.tabel as onderdeel,
    case when t.rls then 'OK' else 'FOUT' end as oordeel,
    case when t.rls then 'Row Level Security staat aan' else 'Row Level Security staat UIT' end as bevinding
  from tabellen t
  union all
  -- 2. RLS aan maar geen enkele regel: dan kan niemand (behalve de service-rol) erbij. Kan bewust zijn.
  select 2, t.tabel, 'LET OP', 'RLS staat aan maar er is geen enkele toegangsregel (niemand kan lezen/schrijven via de app)'
  from tabellen t where t.rls and not exists (select 1 from beleid b where b.tabel = t.tabel)
  union all
  -- 3. Een toegangsregel die niet naar de ingelogde gebruiker kijkt.
  select 3, b.tabel || ' · ' || b.naam,
    case when b.regel ilike '%auth.uid()%' then 'OK' else 'LET OP' end,
    case when b.regel ilike '%auth.uid()%' then 'regel (' || b.cmd || ') beperkt tot eigen rijen'
         else 'regel (' || b.cmd || ', rollen ' || b.rollen || ') controleert niet op auth.uid(): ' || left(trim(b.regel), 160) end
  from beleid b
  union all
  -- 4. Rechten voor niet-ingelogde bezoekers (anon) op een tabel.
  select 4, a.tabel, case when t.rls then 'LET OP' else 'FOUT' end,
    'niet-ingelogde bezoekers (anon) hebben rechten: ' || a.rechten ||
    case when t.rls then ' (RLS houdt ze tegen zolang geen regel anon toelaat)' else ' en RLS staat uit!' end
  from anon_rechten a join tabellen t on t.tabel = a.tabel
  union all
  -- 5. Functies die met eigenaarsrechten draaien (security definer).
  select 5, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
    case when p.prorettype = 'trigger'::regtype then 'OK'
         when has_function_privilege('anon', p.oid, 'execute') then 'FOUT'
         when p.proconfig is null or not exists (select 1 from unnest(p.proconfig) x where x like 'search_path=%') then 'LET OP'
         else 'OK' end,
    case when p.prorettype = 'trigger'::regtype then 'triggerfunctie: kan alleen als trigger draaien, niet los worden aangeroepen'
         when has_function_privilege('anon', p.oid, 'execute') then 'draait met eigenaarsrechten en is aan te roepen door niet-ingelogde bezoekers'
         when p.proconfig is null or not exists (select 1 from unnest(p.proconfig) x where x like 'search_path=%') then 'draait met eigenaarsrechten zonder vaste search_path'
         else 'eigenaarsrechten, alleen voor ingelogde gebruikers, vaste search_path' end
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
)
select oordeel, onderdeel, bevinding
from bevindingen
order by case oordeel when 'FOUT' then 0 when 'LET OP' then 1 else 2 end, volgorde, onderdeel;

-- Opslag (bonnetjes en dergelijke): een "public" bucket is voor iedereen met de link te lezen.
select case when public then 'LET OP' else 'OK' end as oordeel, 'opslag: ' || name as onderdeel,
       case when public then 'bucket is openbaar: bestanden zijn zonder inloggen op te vragen' else 'bucket is privé' end as bevinding
from storage.buckets;
