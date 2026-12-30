-- toegang_aanvragen.sql — bewaart "Toegang aanvragen" van het inlogscherm. Uitvoeren in Supabase: SQL Editor.
--
-- Alleen de Edge Function `toegang` (service role) schrijft en leest hier; vanuit de app of de browser kan niemand erbij:
-- RLS staat aan, er zijn bewust geen policies, en de rechten voor anon en authenticated zijn ingetrokken.
-- De IP-hash is een SHA-256 van het IP-adres met een zout; het IP-adres zelf wordt niet bewaard.

create table if not exists public.toegang_aanvragen (
  id             uuid primary key default gen_random_uuid(),
  gemaakt        timestamptz not null default now(),
  naam           text not null,
  email          text not null,
  reden          text not null default '',
  ip_hash        text not null default '',
  status         text not null default 'open' check (status in ('open', 'afgehandeld', 'afgewezen')),
  mail_verzonden boolean not null default false
);

create index if not exists toegang_aanvragen_gemaakt_idx on public.toegang_aanvragen (gemaakt desc);
create index if not exists toegang_aanvragen_email_idx   on public.toegang_aanvragen (email, gemaakt desc);
create index if not exists toegang_aanvragen_ip_idx      on public.toegang_aanvragen (ip_hash, gemaakt desc);

alter table public.toegang_aanvragen enable row level security;
revoke all on table public.toegang_aanvragen from anon, authenticated;
-- De Edge Function werkt met de service-role; die krijgt expliciet precies de rechten die de functie nodig heeft.
grant select, insert, update on table public.toegang_aanvragen to service_role;

-- Controle: moet 'true' geven (RLS aan) en 0 policies.
select relrowsecurity as rls_aan, (select count(*) from pg_policies where tablename = 'toegang_aanvragen') as policies
from pg_class where oid = 'public.toegang_aanvragen'::regclass;
