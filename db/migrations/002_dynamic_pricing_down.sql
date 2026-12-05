-- StudioPass — undo migration 002. Drops the price tiers (classes go back to a flat price).
begin;

alter table if exists classes   drop constraint if exists classes_price_tiers;
alter table if exists proposals drop constraint if exists proposals_price_tiers;
alter table if exists classes   drop column if exists price_tiers;
alter table if exists proposals drop column if exists price_tiers;
drop function if exists studiopass_valid_price_tiers(jsonb);

commit;
