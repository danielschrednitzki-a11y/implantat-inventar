-- Implantat-Inventar: Datenbank-Einrichtung für Supabase
-- Im Supabase-Dashboard unter "SQL Editor" -> "New query" komplett einfügen und "Run" klicken.
-- Kann gefahrlos mehrfach ausgeführt werden.

-- ---------------------------------------------------------------- Tabellen
create table if not exists public.artikel (
  id          text primary key default ('A-' || upper(substr(md5(random()::text), 1, 10))),
  schrank     text not null,
  kategorie   text not null default '',
  hersteller  text not null default '',
  bezeichnung text not null,
  groesse     text not null default '',
  ref         text not null default '',
  gtin        text not null default '',
  soll        integer not null default 0 check (soll >= 0),
  mindest     integer not null default 1 check (mindest >= 0),
  aktiv       boolean not null default true,
  fach        integer,           -- Reihenfolge im Schrank (Schrankansicht)
  kachel_x    integer,           -- Position in der Kachelansicht
  kachel_y    integer,
  erstellt    timestamptz not null default now()
);
create index if not exists artikel_gtin on public.artikel (gtin) where gtin <> '';

-- Jede Zu-/Abbuchung eine Zeile. Ist-Bestand = Summe der Mengen.
create table if not exists public.buchungen (
  id         bigint generated always as identity primary key,
  zeitpunkt  timestamptz not null default now(),
  artikel_id text not null references public.artikel(id),
  menge      integer not null check (menge <> 0),
  art        text not null check (art in ('Eingang', 'Entnahme', 'Inventur', 'Korrektur')),
  benutzer   text not null default '',
  info       text not null default '',
  konto      uuid default auth.uid()
);
create index if not exists buchungen_artikel on public.buchungen (artikel_id);

alter table public.artikel add column if not exists fach     integer;
alter table public.artikel add column if not exists kachel_x integer;
alter table public.artikel add column if not exists kachel_y integer;

-- ---------------------------------------------------------------- Bestand mit Ampel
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

-- ---------------------------------------------------------------- Zugriffsschutz
-- Nur angemeldete Benutzer (von dir im Dashboard angelegt) dürfen lesen/schreiben.
alter table public.artikel   enable row level security;
alter table public.buchungen enable row level security;

drop policy if exists "angemeldet lesen"     on public.artikel;
drop policy if exists "angemeldet anlegen"   on public.artikel;
drop policy if exists "angemeldet aendern"   on public.artikel;
drop policy if exists "angemeldet lesen"     on public.buchungen;
drop policy if exists "angemeldet buchen"    on public.buchungen;

create policy "angemeldet lesen"   on public.artikel   for select to authenticated using (true);
create policy "angemeldet anlegen" on public.artikel   for insert to authenticated with check (true);
create policy "angemeldet aendern" on public.artikel   for update to authenticated using (true) with check (true);
create policy "angemeldet lesen"   on public.buchungen for select to authenticated using (true);
create policy "angemeldet buchen"  on public.buchungen for insert to authenticated with check (true);
-- Buchungen können bewusst NICHT geändert oder gelöscht werden (Nachvollziehbarkeit).
-- Korrekturen erfolgen als neue Buchung.

revoke all on public.artikel, public.buchungen, public.bestand from anon;
grant select, insert, update on public.artikel to authenticated;
grant select, insert on public.buchungen to authenticated;
grant select on public.bestand to authenticated;

-- ---------------------------------------------------------------- Live-Aktualisierung
do $$ begin
  alter publication supabase_realtime add table public.buchungen, public.artikel;
exception when duplicate_object then null; end $$;
