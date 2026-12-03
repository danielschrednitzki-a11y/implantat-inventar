-- Implantat-Inventar: Erweiterung "Anordnung" (Schubkästen in der Schrankansicht, Kachelpositionen)
-- Einmalig im Supabase-Dashboard unter "SQL Editor" -> "New query" einfügen und "Run" klicken.
-- Kann gefahrlos mehrfach ausgeführt werden. Bestehende Daten bleiben erhalten.

alter table public.artikel add column if not exists fach     integer;  -- Reihenfolge im Schrank
alter table public.artikel add column if not exists kachel_x integer;  -- Spalte in der Kachelansicht
alter table public.artikel add column if not exists kachel_y integer;  -- Zeile in der Kachelansicht

-- Ansicht neu anlegen, damit sie die neuen Spalten enthält
drop view if exists public.bestand;
create view public.bestand with (security_invoker = true) as
select a.*,
       coalesce(b.ist, 0)::int as ist,
       case when coalesce(b.ist, 0) >= a.soll then 'grün'
            when coalesce(b.ist, 0) > 0 and coalesce(b.ist, 0) >= a.mindest then 'gelb'
            else 'rot' end as status
from public.artikel a
left join (select artikel_id, sum(menge) as ist from public.buchungen group by artikel_id) b
  on b.artikel_id = a.id
where a.aktiv;

revoke all on public.bestand from anon;
grant select on public.bestand to authenticated;
