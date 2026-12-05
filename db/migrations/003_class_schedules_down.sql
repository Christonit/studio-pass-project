-- StudioPass — undo migration 003. Drops the weekly schedules (classes keep their sessions).
begin;

alter table if exists classes drop constraint if exists classes_schedule;
alter table if exists classes drop column if exists schedule;
drop function if exists studiopass_valid_schedule(jsonb);

commit;
