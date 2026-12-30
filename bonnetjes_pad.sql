-- Bonnetjes: pad in Storage per bijlage (jaar/maand-mappen). Uitvoeren in Supabase → SQL Editor.
-- Veilig om vaker te draaien. Doet niets aan bestaande bijlagen: die blijven op hun oude pad
-- (<user_id>/<bid>) werken tot je in de app Beheer → "Bonnetjes: overzetten naar Storage" gebruikt.
--
-- Nieuw pad:  <user_id>/<jjjj>/<mm>/<bid>-<bestandsnaam>
-- De bestaande rechten op de bucket blijven voldoende: ze controleren alleen of de eerste map jouw user_id is.

alter table public.bonnetjes add column if not exists pad text;

-- Het pad moet altijd in je eigen map staan (extra vangnet bovenop de rechten van de bucket).
alter table public.bonnetjes drop constraint if exists bonnetjes_pad_eigen_map;
alter table public.bonnetjes add constraint bonnetjes_pad_eigen_map
  check (pad is null or pad like user_id::text || '/%');

-- Controle (mag je draaien): hoeveel bijlagen staan al op het nieuwe pad?
-- select count(*) filter (where pad is not null) as nieuw_pad, count(*) filter (where pad is null) as oud_pad from public.bonnetjes;
