-- =============================================================================
-- StudioPass — migration 002: dynamic pricing by fill
-- Adds price tiers to classes and proposals. Only ADDS columns: every existing
-- row keeps its data and gets an empty tier list (= flat price, as before).
-- Safe to run more than once.
--
--   price_tiers  jsonb array, sorted by at_percent, at most 5 entries:
--                [{"at_percent": 50, "credits": 7}, {"at_percent": 80, "credits": 10}]
--                "once 50% of a session's spots are booked, the next spots cost
--                7 credits; from 80% on, 10". Below the first tier the class's
--                credit_cost applies. sessions.credit_override still wins.
--
-- Price charged = bookings.credits_spent, fixed at booking time, so refunds
-- and reports are unaffected.
-- Undo: db/migrations/002_dynamic_pricing_down.sql
-- =============================================================================

begin;

-- Checks one tier list: an array of 0–5 objects with whole-number at_percent
-- (1–99) and credits (1–20).
create or replace function studiopass_valid_price_tiers(tiers jsonb) returns boolean
language sql immutable as $$
  select jsonb_typeof(tiers) = 'array'
     and jsonb_array_length(tiers) <= 5
     and not exists (
       select 1 from jsonb_array_elements(tiers) t
       where jsonb_typeof(t) <> 'object'
          or jsonb_typeof(t -> 'at_percent') <> 'number'
          or jsonb_typeof(t -> 'credits') <> 'number'
          or (t ->> 'at_percent')::numeric not between 1 and 99
          or (t ->> 'credits')::numeric not between 1 and 20
          or (t ->> 'at_percent')::numeric <> trunc((t ->> 'at_percent')::numeric)
          or (t ->> 'credits')::numeric <> trunc((t ->> 'credits')::numeric)
     )
$$;

alter table classes   add column if not exists price_tiers jsonb not null default '[]'::jsonb;
alter table proposals add column if not exists price_tiers jsonb not null default '[]'::jsonb;

alter table classes   drop constraint if exists classes_price_tiers;
alter table classes   add  constraint classes_price_tiers   check (studiopass_valid_price_tiers(price_tiers));
alter table proposals drop constraint if exists proposals_price_tiers;
alter table proposals add  constraint proposals_price_tiers check (studiopass_valid_price_tiers(price_tiers));

commit;
