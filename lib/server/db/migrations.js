// Migrations for the JSON store (data/db.json).
//
// Each one upgrades data saved by an older version in place and never drops
// rows, so existing users, bookings and credits survive. The store runs them
// when it loads the file (and again if a running dev server still holds older
// data). db.meta.schema_version records how far a file has been migrated.
//
// Keep this list in step with db/migrations/*.sql for Postgres. SQL 003 (class
// schedules) needs no step here: schedule.js already infers a schedule for
// classes saved without one, using the same rule the SQL fill-in uses.

const MIGRATIONS = [
  // 1: baseline (everything before versioning). Nothing to change.
  () => {},

  // 2: dynamic pricing. Classes and proposals get price tiers (none = flat price).
  (db) => {
    for (const c of db.classes) c.price_tiers ??= [];
    for (const p of db.proposals) p.price_tiers ??= [];
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Brings `db` up to SCHEMA_VERSION. Returns the versions applied (empty if none). */
export function migrate(db) {
  db.meta ??= {};
  const from = db.meta.schema_version ?? 0;
  const applied = [];
  for (let v = from; v < SCHEMA_VERSION; v++) {
    MIGRATIONS[v](db);
    applied.push(v + 1);
  }
  db.meta.schema_version = Math.max(from, SCHEMA_VERSION);
  return applied;
}
