-- rls_aanscherpen.sql — extra slot op de tabelrechten. Draai dit zelf in Supabase → SQL Editor → Run.
-- Verandert GEEN gegevens en GEEN toegangsregels (RLS); het trekt alleen rechten in die de app niet gebruikt.
--   1. Niet-ingelogde bezoekers (anon): geen enkel tabelrecht meer. De app leest pas na het inloggen.
--   2. Ingelogde gebruikers: geen TRUNCATE (tabel leegmaken valt niet onder RLS), TRIGGER of REFERENCES.
--      Lezen, toevoegen, wijzigen en verwijderen van je eigen rijen blijft gewoon werken.
--   3. Hetzelfde voor tabellen die later worden aangemaakt.
-- De serverkant (Edge Functions met service_role, nachtelijke back-up) verandert niet.
-- Opnieuw draaien mag. Onderaan hoort één regel te verschijnen met twee keer 0.

begin;

revoke all on all tables in schema public from anon, public;
revoke truncate, trigger, references on all tables in schema public from authenticated;

alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke truncate, trigger, references on tables from authenticated;

commit;

-- Controle (alleen lezen).
select
  count(*) filter (where grantee in ('anon', 'PUBLIC')) as rechten_niet_ingelogd,
  count(*) filter (where grantee = 'authenticated' and privilege_type in ('TRUNCATE', 'TRIGGER', 'REFERENCES')) as overbodige_rechten_ingelogd
from information_schema.role_table_grants
where table_schema = 'public';
