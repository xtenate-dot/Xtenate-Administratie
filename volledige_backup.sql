-- volledige_backup.sql — volledige back-up en alles-of-niets herstel.
-- Draai dit zelf in Supabase → SQL Editor → Run. Opnieuw draaien mag.
--
-- Dit script verandert GEEN administratiegegevens. Het maakt alleen functies aan en staat bij cloud_backups
-- een extra soort toe ('veiligheid'). Pas als je in de app TERUGZETTEN typt, wordt er iets teruggezet.
--
-- Wat er gebeurt bij terugzetten (in één transactie: lukt één stap niet, dan verandert er niets):
--   1. tabellen op slot, veiligheidskopie van de stand van nu in cloud_backups;
--   2. administratie VERVANGEN door de back-up (boekingen, relaties, voorraad, loten, instellingen, facturen, ...);
--   3. Bol-/webshopgegevens en de bankinbox AANVULLEN: wat later is opgehaald blijft staan, want Bol geeft oude
--      bestellingen niet opnieuw. Bankregels van na de back-up komen weer als 'nieuw' in de inbox;
--   4. rij voor rij controleren of er precies staat wat in de back-up zit.
-- Nooit in de back-up: banksessies, geheimen, inloggegevens. Bonnetjes (bestanden) worden niet aangeraakt.
--
-- Vervangt de functies uit cloud_backup.sql (maak_cloud_backup_voor) en cloud_herstel.sql (herstel_cloud_backup).

begin;

alter table public.cloud_backups drop constraint if exists cloud_backups_reden_check;
alter table public.cloud_backups add constraint cloud_backups_reden_check check (reden in ('nacht', 'handmatig', 'veiligheid'));

-- ─── Welke tabellen, in welke volgorde (eerst waar andere tabellen naar verwijzen) ───────────────────────────
create or replace function public.volledige_backup_tabellen()
returns table(volgnr int, tabel text, wijze text) language sql immutable set search_path = pg_catalog, pg_temp as $$
  values
    (1,  'grootboekrekeningen',  'vervangen'), (2,  'bankrekeningen',    'vervangen'), (3,  'productgroepen',   'vervangen'),
    (4,  'relaties',             'vervangen'), (5,  'hnvi_loten',        'vervangen'), (6,  'voorraadartikelen', 'vervangen'),
    (7,  'boekingen',            'vervangen'), (8,  'transacties',       'vervangen'), (9,  'maandsaldi',       'vervangen'),
    (10, 'jaartotalen',          'vervangen'), (11, 'voorraadstanden',   'vervangen'), (12, 'voorraadmutaties', 'vervangen'),
    (13, 'notities',             'vervangen'), (14, 'bijlagen',          'vervangen'), (15, 'instellingen',     'vervangen'),
    (16, 'controle_negeer',      'vervangen'), (17, 'import_logboek',    'vervangen'), (18, 'app_data',         'vervangen'),
    (20, 'bank_inbox',           'inbox'),
    (30, 'bol_bestellingen',     'aanvullen'), (31, 'bol_facturen',      'aanvullen'), (32, 'bol_retouren',     'aanvullen'),
    (33, 'webshop_bestellingen', 'aanvullen'),
    (40, 'bank_koppelingen',     'koppeling'), (41, 'bonnetjes',         'alleen lezen')
$$;
revoke all on function public.volledige_backup_tabellen() from public, anon, authenticated;

-- ─── Export ──────────────────────────────────────────────────────────────────────────────────────────────────
-- p_met_winkel = false laat de (grote) Bol- en webshoptabellen weg; zo blijft de nachtelijke kopie klein.
create or replace function public.volledige_backup_voor(p_user uuid, p_met_winkel boolean)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v jsonb := jsonb_build_object('opbouw', 2, 'gemaakt', now());
  v_tel jsonb := '{}'::jsonb;
  v_rijen jsonb; v_mist jsonb;
  r record;
begin
  for r in select t.tabel, t.wijze from public.volledige_backup_tabellen() t
           where to_regclass('public.' || t.tabel) is not null and (p_met_winkel or t.wijze <> 'aanvullen') order by t.volgnr loop
    execute format('select coalesce(jsonb_agg(to_jsonb(t) - ''user_id''), ''[]''::jsonb) from public.%I t where t.user_id = $1%s',
      r.tabel, case when r.tabel = 'app_data' then ' and t.sleutel <> ''herstel_marker''' else '' end)
      into v_rijen using p_user;
    if r.wijze = 'koppeling' then
      -- Alleen deze velden; session_id en account_uid (toegang tot je bank) gaan nooit mee.
      select coalesce(jsonb_agg((select jsonb_object_agg(k.key, k.value) from jsonb_each(e) k
               where k.key in ('id', 'aspsp_naam', 'iban', 'rek', 'geldig_tot', 'status'))), '[]'::jsonb)
        into v_rijen from jsonb_array_elements(v_rijen) e;
    end if;
    v := v || jsonb_build_object(r.tabel, v_rijen);
    v_tel := v_tel || jsonb_build_object(r.tabel, jsonb_array_length(v_rijen));
  end loop;
  -- Komt er later een tabel bij die hier nog niet in staat, dan wordt dat gemeld in plaats van stil overgeslagen.
  select coalesce(jsonb_agg(c.relname order by c.relname), '[]'::jsonb) into v_mist
  from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and c.relname not in (select t.tabel from public.volledige_backup_tabellen() t)
    and c.relname not in ('cloud_backups', 'bank_koppeling_pogingen', 'bank_cron_geheim', 'logboek', 'toegang_aanvragen', 'bezoeken', 'bezoeken_dag');
  return v || jsonb_build_object('aantallen', v_tel, 'niet_meegenomen', v_mist);
end $$;
revoke all on function public.volledige_backup_voor(uuid, boolean) from public, anon, authenticated;

create or replace function public.exporteer_volledige_backup()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp set statement_timeout = '55s' as $$
begin
  if auth.uid() is null then raise exception 'Niet ingelogd' using errcode = '28000'; end if;
  return public.volledige_backup_voor(auth.uid(), true);
end $$;
revoke all on function public.exporteer_volledige_backup() from public, anon;
grant execute on function public.exporteer_volledige_backup() to authenticated;

-- ─── Nachtelijke en handmatige kopie: voortaan alle administratietabellen (zonder de grote Bol-tabellen) ─────
create or replace function public.maak_cloud_backup_voor(p_user uuid, p_reden text)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_inhoud jsonb; v_hash text; v_id bigint; v_laatste text;
begin
  v_inhoud := public.volledige_backup_voor(p_user, p_reden = 'veiligheid');
  -- De hash negeert het tijdstip, zodat een ongewijzigde nacht geen nieuwe kopie oplevert.
  v_hash := md5((v_inhoud - 'gemaakt')::text);
  if p_reden = 'nacht' then
    select hash into v_laatste from public.cloud_backups where user_id = p_user order by gemaakt desc limit 1;
    if v_laatste = v_hash then return null; end if;
  end if;
  insert into public.cloud_backups (user_id, reden, hash, aantallen, inhoud)
  values (p_user, p_reden, v_hash, v_inhoud->'aantallen', v_inhoud) returning id into v_id;
  -- Bewaren: de laatste 30 nachtelijke, 10 handmatige en 3 veiligheidskopieën.
  delete from public.cloud_backups b where b.user_id = p_user and b.reden = p_reden and b.id not in
    (select c.id from public.cloud_backups c where c.user_id = p_user and c.reden = p_reden order by c.gemaakt desc, c.id desc
     limit case p_reden when 'nacht' then 30 when 'handmatig' then 10 else 3 end);
  return v_id;
end $$;
revoke all on function public.maak_cloud_backup_voor(uuid, text) from public, anon, authenticated;

-- ─── Herstel (kern; niet rechtstreeks aan te roepen) ─────────────────────────────────────────────────────────
create or replace function public.volledig_herstel_voor(p_user uuid, p_inhoud jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '10s' as $$
declare
  v jsonb := p_inhoud;
  v_nu jsonb := '{}'::jsonb; v_straks jsonb := '{}'::jsonb; v_onbekend jsonb := '[]'::jsonb; v_ongewijzigd jsonb := '[]'::jsonb;
  v_sleutels jsonb; v_marker jsonb; v_rijen jsonb; v_veilig bigint;
  v_velden text[]; v_kol text; v_pk text; v_zet text; v_extra text[];
  n bigint; n_af bigint; r record; s record;
begin
  if p_user is null then raise exception 'Niet ingelogd' using errcode = '28000'; end if;
  if v is null or jsonb_typeof(v) <> 'object' then raise exception 'Dit is geen geldige back-up'; end if;
  if coalesce(jsonb_typeof(v->'boekingen'), '') <> 'array' or coalesce(jsonb_typeof(v->'app_data'), '') <> 'array' then
    raise exception 'Deze back-up is niet volledig: boekingen of instellingen ontbreken';
  end if;
  if jsonb_array_length(v->'boekingen') = 0 then raise exception 'Deze back-up bevat geen boekingen; terugzetten is geweigerd'; end if;
  if jsonb_array_length(v->'app_data') = 0 then raise exception 'Deze back-up bevat geen instellingen, facturen en voorraadlijsten; terugzetten is geweigerd'; end if;

  -- Een tabel buiten de vervangen reeks die ernaar verwijst, zou bij het wissen rijen kunnen verliezen: dan stoppen.
  select string_agg(distinct format('%s → %s', c.conrelid::regclass, c.confrelid::regclass), ', ') into v_kol
  from pg_constraint c join pg_class k on k.oid = c.conrelid join pg_class o on o.oid = c.confrelid
  where c.contype = 'f' and o.relnamespace = 'public'::regnamespace
    and o.relname in (select t.tabel from public.volledige_backup_tabellen() t where t.wijze = 'vervangen')
    and not (k.relnamespace = 'public'::regnamespace and k.relname in (select t.tabel from public.volledige_backup_tabellen() t where t.wijze = 'vervangen'));
  if v_kol is not null then raise exception 'Terugzetten is geweigerd: onbekende verwijzing tussen tabellen (%)', v_kol; end if;

  -- 1) Op slot: tijdens het terugzetten kan niets anders in deze tabellen schrijven.
  perform pg_advisory_xact_lock(hashtext('volledig_herstel:' || p_user::text));
  for r in select t.tabel, t.wijze from public.volledige_backup_tabellen() t
           where to_regclass('public.' || t.tabel) is not null and t.wijze <> 'alleen lezen' order by t.volgnr loop
    execute format('lock table public.%I in share row exclusive mode', r.tabel);
    execute format('select count(*) from public.%I where user_id = $1%s', r.tabel,
      case when r.tabel = 'app_data' then ' and sleutel <> ''herstel_marker''' else '' end) into n using p_user;
    v_nu := v_nu || jsonb_build_object(r.tabel, n);
  end loop;

  for r in select t.tabel, t.wijze from public.volledige_backup_tabellen() t where t.wijze <> 'alleen lezen' order by t.volgnr loop
    if v ? r.tabel then
      if jsonb_typeof(v->r.tabel) <> 'array' or exists (select 1 from jsonb_array_elements(v->r.tabel) e where jsonb_typeof(e) <> 'object') then
        raise exception 'Deze back-up heeft een onverwachte opbouw bij %', r.tabel;
      end if;
      if to_regclass('public.' || r.tabel) is null then
        if jsonb_array_length(v->r.tabel) > 0 then raise exception 'De tabel % uit de back-up bestaat niet in deze database', r.tabel; end if;
        v := v - r.tabel;
      end if;
    elsif r.wijze = 'vervangen' and to_regclass('public.' || r.tabel) is not null then
      -- Zit deze tabel niet in de back-up (oudere kopie), dan gaan de huidige rijen ongewijzigd terug.
      execute format('select coalesce(jsonb_agg(to_jsonb(t) - ''user_id''), ''[]''::jsonb) from public.%I t where t.user_id = $1', r.tabel)
        into v_rijen using p_user;
      v := v || jsonb_build_object(r.tabel, v_rijen);
      v_ongewijzigd := v_ongewijzigd || to_jsonb(r.tabel);
    end if;
  end loop;

  -- De herstelmarkering hoort niet bij de administratie.
  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_rijen from jsonb_array_elements(v->'app_data') e where e->>'sleutel' is distinct from 'herstel_marker';
  v := v || jsonb_build_object('app_data', v_rijen);
  -- Welke lijsten staan er nu óf straks in de cloud? De app ruimt daarvan de verouderde lokale kopie op.
  select coalesce(jsonb_agg(distinct x.sleutel), '[]'::jsonb) into v_sleutels from (
    select a.sleutel from public.app_data a where a.user_id = p_user and a.sleutel <> 'herstel_marker'
    union select e->>'sleutel' from jsonb_array_elements(v_rijen) e) x;

  v_veilig := public.maak_cloud_backup_voor(p_user, 'veiligheid');

  -- 2) Vervangen: eerst alles weg (andersom, vanwege de verwijzingen), dan alles erin.
  for r in select t.tabel from public.volledige_backup_tabellen() t where t.wijze = 'vervangen' and v ? t.tabel order by t.volgnr desc loop
    execute format('delete from public.%I where user_id = $1', r.tabel) using p_user;
  end loop;

  for r in select t.tabel, t.wijze from public.volledige_backup_tabellen() t
           where t.wijze in ('vervangen', 'inbox', 'aanvullen') and v ? t.tabel order by t.volgnr loop
    select coalesce(jsonb_agg(e || jsonb_build_object('user_id', p_user)), '[]'::jsonb) into v_rijen from jsonb_array_elements(v->r.tabel) e;
    select coalesce(array_agg(distinct k), '{}') into v_velden from jsonb_array_elements(v_rijen) e, jsonb_object_keys(e) k;

    -- Alleen kolommen die in de back-up staan; berekende kolommen vult de database zelf, nieuwe kolommen krijgen hun standaardwaarde.
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_kol
    from pg_attribute a where a.attrelid = ('public.' || quote_ident(r.tabel))::regclass and a.attnum > 0 and not a.attisdropped
      and a.attgenerated = '' and a.attname = any(v_velden) and not (r.wijze = 'inbox' and a.attname = 'id');
    select array_agg(k) into v_extra from unnest(v_velden) k
    where not exists (select 1 from pg_attribute a where a.attrelid = ('public.' || quote_ident(r.tabel))::regclass and a.attname = k and a.attnum > 0 and not a.attisdropped);
    if v_extra is not null then v_onbekend := v_onbekend || jsonb_build_object('tabel', r.tabel, 'kolommen', to_jsonb(v_extra)); end if;

    if r.wijze = 'inbox' then
      -- De boekingen van na de back-up zijn weg, dus de bankregels van na de back-up moeten opnieuw bekeken worden.
      execute format('update public.%I t set status = ''nieuw'' where t.user_id = $1 and t.status is distinct from ''nieuw'' and not exists (
          select 1 from jsonb_array_elements($2) e where e->>''bank_koppeling_id'' = t.bank_koppeling_id::text and e->>''entry_reference'' = t.entry_reference::text)', r.tabel)
        using p_user, v_rijen;
    end if;

    if jsonb_array_length(v_rijen) > 0 then
      if r.wijze = 'vervangen' then
        execute format('insert into public.%1$I (%2$s) overriding system value select %2$s from jsonb_populate_recordset(null::public.%1$I, $1)', r.tabel, v_kol) using v_rijen;
      elsif r.wijze = 'inbox' then
        execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1)
          on conflict (user_id, bank_koppeling_id, entry_reference) do update set status = excluded.status', r.tabel, v_kol) using v_rijen;
      else
        select string_agg(quote_ident(a.attname), ', ') into v_pk from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = ('public.' || quote_ident(r.tabel))::regclass and i.indisprimary;
        select string_agg(format('%1$I = excluded.%1$I', a.attname), ', ') into v_zet from pg_attribute a
        where a.attrelid = ('public.' || quote_ident(r.tabel))::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attname = any(v_velden);
        -- Staat de rij er al, dan wint de versie die het laatst is opgehaald.
        execute format('insert into public.%1$I as t (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1)
          on conflict (%3$s) do update set %4$s where t.opgehaald_op < excluded.opgehaald_op', r.tabel, v_kol, v_pk, v_zet) using v_rijen;
      end if;
    end if;

    -- 3) Controle.
    execute format('select count(*) from public.%I where user_id = $1', r.tabel) into n using p_user;
    if r.wijze = 'vervangen' then
      if n <> jsonb_array_length(v_rijen) then
        raise exception 'Controle mislukt bij %: % rijen in plaats van %. Alles is teruggedraaid', r.tabel, n, jsonb_array_length(v_rijen);
      end if;
      if n > 0 then
        execute format('select count(*) from (select to_jsonb(a) from (select %2$s from jsonb_populate_recordset(null::public.%1$I, $1)) a
          except all select to_jsonb(b) from (select %2$s from public.%1$I where user_id = $2) b) x', r.tabel, v_kol) into n_af using v_rijen, p_user;
        if n_af > 0 then raise exception 'Controle mislukt bij %: % rijen wijken af van de back-up. Alles is teruggedraaid', r.tabel, n_af; end if;
      end if;
    else
      if n < greatest(jsonb_array_length(v_rijen), coalesce((v_nu->>r.tabel)::bigint, 0)) then
        raise exception 'Controle mislukt bij %: er zijn rijen verdwenen. Alles is teruggedraaid', r.tabel;
      end if;
    end if;
    v_straks := v_straks || jsonb_build_object(r.tabel, n);

    -- Automatisch genummerde kolommen: de teller mag nooit achterlopen op de teruggezette nummers.
    for s in select a.attname, pg_get_serial_sequence('public.' || quote_ident(r.tabel), a.attname) as reeks from pg_attribute a
             where a.attrelid = ('public.' || quote_ident(r.tabel))::regclass and a.attnum > 0 and not a.attisdropped loop
      if s.reeks is not null then
        execute format('select setval(%L, m) from (select max(%I) as m from public.%I) x, %s q where x.m > q.last_value', s.reeks, s.attname, r.tabel, s.reeks);
      end if;
    end loop;
  end loop;

  -- Bankkoppelingen: alleen de gekozen eigen rekening, en alleen bij koppelingen die nog bestaan.
  if v ? 'bank_koppelingen' then
    update public.bank_koppelingen k set rek = e->>'rek' from jsonb_array_elements(v->'bank_koppelingen') e
    where k.user_id = p_user and k.id::text = e->>'id' and k.rek is distinct from (e->>'rek');
  end if;

  v_marker := jsonb_build_object('id', gen_random_uuid(), 'tijd', now(), 'sleutels', v_sleutels);
  insert into public.app_data (user_id, sleutel, waarde) values (p_user, 'herstel_marker', v_marker);
  set constraints all immediate;

  return jsonb_build_object('nu', v_nu, 'straks', v_straks, 'niet_in_backup', v_ongewijzigd, 'onbekende_kolommen', v_onbekend,
    'veiligheidskopie', v_veilig, 'marker', v_marker);
end $$;
revoke all on function public.volledig_herstel_voor(uuid, jsonb) from public, anon, authenticated;

-- ─── Voor de app: back-upbestand terugzetten ─────────────────────────────────────────────────────────────────
-- Zonder bevestiging: een proef. Alles wordt echt uitgevoerd en gecontroleerd, en daarna volledig teruggedraaid.
create or replace function public.herstel_volledige_backup(p_inhoud jsonb, p_bevestiging text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp set statement_timeout = '55s' as $$
declare v_uit jsonb;
begin
  if auth.uid() is null then raise exception 'Niet ingelogd' using errcode = '28000'; end if;
  if p_bevestiging = 'TERUGZETTEN' then
    return public.volledig_herstel_voor(auth.uid(), p_inhoud) || jsonb_build_object('proef', false);
  end if;
  if p_bevestiging is not null then raise exception 'Bevestiging klopt niet; er is niets veranderd'; end if;
  begin
    v_uit := public.volledig_herstel_voor(auth.uid(), p_inhoud);
    raise exception 'proef' using errcode = 'XT001';
  exception when sqlstate 'XT001' then
    return (v_uit - 'marker' - 'veiligheidskopie') || jsonb_build_object('proef', true);
  end;
end $$;
revoke all on function public.herstel_volledige_backup(jsonb, text) from public, anon;
grant execute on function public.herstel_volledige_backup(jsonb, text) to authenticated;

-- ─── Voor de app: een cloud-back-up uit de lijst terugzetten ─────────────────────────────────────────────────
create or replace function public.herstel_cloud_backup(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp set statement_timeout = '55s' as $$
declare v jsonb; v_uit jsonb;
begin
  if auth.uid() is null then raise exception 'Niet ingelogd' using errcode = '28000'; end if;
  select inhoud into v from public.cloud_backups where id = p_id and user_id = auth.uid();
  if v is null then raise exception 'Back-up niet gevonden'; end if;
  v_uit := public.volledig_herstel_voor(auth.uid(), v);
  return (v_uit->'straks') || v_uit;
end $$;
revoke all on function public.herstel_cloud_backup(bigint) from public, anon;
grant execute on function public.herstel_cloud_backup(bigint) to authenticated;

notify pgrst, 'reload schema';
commit;

-- ─── Controle (alleen lezen). Er hoort overal 'OK' te staan. ─────────────────────────────────────────────────
with lijst as (select * from public.volledige_backup_tabellen()),
fk as (
  select k.relname as kind, o.relname as ouder from pg_constraint c join pg_class k on k.oid = c.conrelid join pg_class o on o.oid = c.confrelid
  where c.contype = 'f' and o.relnamespace = 'public'::regnamespace and o.relname <> k.relname
    and o.relname in (select tabel from lijst where wijze = 'vervangen')
)
select 'verwijzingen tussen tabellen' as controle,
  case when exists (select 1 from fk left join lijst a on a.tabel = fk.kind join lijst b on b.tabel = fk.ouder where a.wijze is distinct from 'vervangen' or a.volgnr < b.volgnr)
       then 'LET OP: ' || (select string_agg(fk.kind || ' → ' || fk.ouder, ', ') from fk left join lijst a on a.tabel = fk.kind join lijst b on b.tabel = fk.ouder where a.wijze is distinct from 'vervangen' or a.volgnr < b.volgnr)
       else 'OK' end as uitkomst
union all
select 'tabellen die niet in de back-up zitten',
  coalesce('LET OP: ' || (select string_agg(c.relname, ', ') from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relname not in (select tabel from lijst)
      and c.relname not in ('cloud_backups', 'bank_koppeling_pogingen', 'bank_cron_geheim', 'logboek', 'toegang_aanvragen', 'bezoeken', 'bezoeken_dag')), 'OK')
union all
select 'niet aan te roepen zonder inloggen',
  case when has_function_privilege('anon', 'public.exporteer_volledige_backup()', 'execute') or has_function_privilege('anon', 'public.herstel_volledige_backup(jsonb, text)', 'execute')
         or has_function_privilege('anon', 'public.herstel_cloud_backup(bigint)', 'execute') or has_function_privilege('authenticated', 'public.volledig_herstel_voor(uuid, jsonb)', 'execute')
         or has_function_privilege('authenticated', 'public.volledige_backup_voor(uuid, boolean)', 'execute') or has_function_privilege('authenticated', 'public.maak_cloud_backup_voor(uuid, text)', 'execute')
       then 'FOUT' else 'OK' end;
