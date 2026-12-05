-- =============================================================================
-- StudioPass — migration 003: weekly class schedules
-- Adds classes.schedule, which the app uses to keep each class stocked with
-- upcoming sessions (lib/server/services/schedule.js). Only ADDS a column and
-- fills it in for classes that already exist; no other data changes.
-- Safe to run more than once: the fill-in only runs when the column is new.
--
--   schedule  jsonb or null (null = no weekly schedule; sessions added by hand)
--             {"days": [1, 3, 5],            weekdays, 0 = Sunday … 6 = Saturday
--              "time": "07:00",              start, studio (New York) time
--              "until": "2027-01-31" | null, last date it runs (null = keeps going)
--              "generated_through": "2026-12-20T05:00:00.000Z" | null}
--                                            sessions already created up to here
--
-- Fill-in for existing classes (same rule the app uses for data saved before
-- schedules existed): the most common New York start time of the class's
-- scheduled sessions, the weekdays it ran on at that time, the proposed end
-- date for classes that came from a proposal, and generated_through = its
-- latest session, so sessions already on the calendar are never doubled.
-- Undo: db/migrations/003_class_schedules_down.sql
-- =============================================================================

begin;

-- Checks one schedule: null, or an object with 1–7 distinct weekdays (0–6),
-- an "HH:MM" time, and optional until / generated_through strings.
create or replace function studiopass_valid_schedule(s jsonb) returns boolean
language sql immutable as $$
  select s is null or (
        jsonb_typeof(s) = 'object'
    and jsonb_typeof(s -> 'days') = 'array'
    and jsonb_array_length(s -> 'days') between 1 and 7
    and not exists (
      select 1 from jsonb_array_elements(s -> 'days') d
      where jsonb_typeof(d) <> 'number' or d::text !~ '^[0-6]$'
    )
    and (select count(distinct d) from jsonb_array_elements(s -> 'days') d) = jsonb_array_length(s -> 'days')
    and coalesce(s ->> 'time', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    and coalesce(jsonb_typeof(s -> 'until'), 'null') in ('null', 'string')
    and coalesce(s ->> 'until', '2000-01-01') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and coalesce(jsonb_typeof(s -> 'generated_through'), 'null') in ('null', 'string')
  )
$$;

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = current_schema() and table_name = 'classes' and column_name = 'schedule') then
    return; -- already applied
  end if;

  alter table classes add column schedule jsonb;

  with s as (
    select id, class_id, starts_at, status,
           to_char(starts_at at time zone 'America/New_York', 'HH24:MI') as t,
           extract(dow from starts_at at time zone 'America/New_York')::int as dow
    from sessions
  ),
  -- Most common start time among scheduled sessions; ties go to the earliest session.
  best as (
    select distinct on (class_id) class_id, t
    from s where status = 'scheduled'
    group by class_id, t
    order by class_id, count(*) desc, min(id)
  ),
  days as (
    select s.class_id, jsonb_agg(distinct s.dow order by s.dow) as days
    from s join best b on b.class_id = s.class_id and b.t = s.t
    where s.status = 'scheduled'
    group by s.class_id
  ),
  latest as (
    select class_id, max(starts_at) as last_start from sessions group by class_id
  )
  update classes c
  set schedule = jsonb_build_object(
    'days', d.days,
    'time', b.t,
    'until', (
      select to_char((p.first_session_at + (p.weekly_repeats - 1) * interval '7 days') at time zone 'America/New_York', 'YYYY-MM-DD')
      from proposals p where p.id = c.proposal_id
    ),
    'generated_through', to_char(l.last_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  )
  from best b
  join days d on d.class_id = b.class_id
  join latest l on l.class_id = b.class_id
  where c.id = b.class_id;
end
$$;

alter table classes drop constraint if exists classes_schedule;
alter table classes add  constraint classes_schedule check (studiopass_valid_schedule(schedule));

commit;
