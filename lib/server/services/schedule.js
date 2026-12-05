// Weekly class schedules.
//
// A class can carry `schedule: { days, time, until, generated_through }`:
//   days  weekdays it runs on (0 = Sunday … 6 = Saturday)
//   time  "HH:MM" start, studio (New York) time
//   until last date it runs, "YYYY-MM-DD" (null = keeps going)
//   generated_through  sessions were already created up to this instant
//
// rollSessions() keeps every active scheduled class stocked with sessions for
// the next RULES.scheduleAheadDays days, so the member calendar never runs dry.
// It only creates sessions after `generated_through`, so a session the studio
// cancelled or moved is never put back.
import { byId, getDb, insert, save } from '../db/store.js';
import { clock, RULES } from '../config.js';
import { badRequest } from '../errors.js';
import { studioDate, studioTime, wallClock, weekdayOf, zonedDate } from '../time.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validates a schedule from a request body. Empty means "no schedule". */
export function parseSchedule(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'object') throw badRequest('Schedule is invalid.');
  const days = [...new Set((Array.isArray(value.days) ? value.days : []).map(Number))].sort();
  if (!days.length) throw badRequest('Pick at least one day for the weekly schedule.');
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw badRequest('Schedule days must be 0 (Sunday) to 6 (Saturday).');
  if (!TIME.test(value.time ?? '')) throw badRequest('Pick a start time for the weekly schedule.');
  const until = value.until || null;
  if (until !== null && (!DATE.test(until) || Number.isNaN(Date.parse(until)))) throw badRequest('Schedule end date is invalid.');
  return { days, time: value.time, until };
}

/** The weekly slot of one session, running for `weeks` weeks. */
export function scheduleFromSession(startIso, weeks) {
  const start = new Date(startIso);
  const last = new Date(start.getTime() + (weeks - 1) * 7 * 86400_000);
  return { days: [weekdayOf(wallClock(start))], time: studioTime(start), until: studioDate(last) };
}

export const sameSchedule = (a, b) =>
  (a ?? null) === (b ?? null) ||
  (!!a && !!b && a.time === b.time && (a.until ?? null) === (b.until ?? null) && a.days.join() === b.days.join());

/**
 * Data saved before classes had schedules: take the most common start time of
 * the class's sessions, and the weekdays it ran on at that time. A class that
 * came from a proposal still ends after the weeks the instructor proposed.
 */
function inferSchedule(cls, sessions) {
  const scheduled = sessions.filter((s) => s.status === 'scheduled');
  if (!scheduled.length) return null;
  const byTime = new Map();
  for (const s of scheduled) {
    const t = studioTime(s.starts_at);
    byTime.set(t, [...(byTime.get(t) ?? []), s]);
  }
  const [time, at] = [...byTime].sort((a, b) => b[1].length - a[1].length)[0];
  const days = [...new Set(at.map((s) => weekdayOf(wallClock(new Date(s.starts_at)))))].sort();
  const latest = sessions.map((s) => s.starts_at).sort().at(-1);
  const proposal = cls.proposal_id ? byId('proposals', cls.proposal_id) : null;
  const until = proposal ? scheduleFromSession(proposal.first_session_at, proposal.weekly_repeats).until : null;
  return { days, time, until, generated_through: latest };
}

const lastRoll = { db: null, at: 0 };

/** Creates the missing upcoming sessions of every active class with a schedule. */
export function rollSessions({ force = false } = {}) {
  const db = getDb();
  const now = clock.now();
  // Cheap to run, but no need to on every request.
  if (!force && lastRoll.db === db && Math.abs(now - lastRoll.at) < 60_000) return 0;
  lastRoll.db = db;
  lastRoll.at = now.getTime();

  const ahead = RULES.scheduleAheadDays;
  const today = wallClock(now);
  const windowEnd = zonedDate({ year: today.year, month: today.month, day: today.day + ahead + 1 });
  let changed = false;
  let created = 0;

  for (const cls of db.classes) {
    const own = db.sessions.filter((s) => s.class_id === cls.id);
    if (cls.schedule === undefined) {
      cls.schedule = inferSchedule(cls, own);
      changed = true;
    }
    const sch = cls.schedule;
    if (!sch || cls.status !== 'active') continue;
    const from = sch.generated_through && new Date(sch.generated_through) > now ? new Date(sch.generated_through) : now;
    if (from >= windowEnd) continue;

    // One session per class per day: skip days that already have one (any status).
    const taken = new Set(own.map((s) => studioDate(s.starts_at)));
    const [hour, minute] = sch.time.split(':').map(Number);
    for (let d = 0; d <= ahead; d++) {
      const day = { year: today.year, month: today.month, day: today.day + d };
      if (!sch.days.includes(weekdayOf(day))) continue;
      const start = zonedDate({ ...day, hour, minute });
      const date = studioDate(start);
      if (start <= from || start >= windowEnd || taken.has(date)) continue;
      if (sch.until && date > sch.until) continue;
      insert('sessions', {
        class_id: cls.id,
        starts_at: start.toISOString(),
        capacity: cls.capacity,
        credit_override: null,
        status: 'scheduled',
        cancel_reason: null,
        created_at: now.toISOString(),
      });
      taken.add(date);
      created++;
    }
    sch.generated_through = windowEnd.toISOString();
    changed = true;
  }
  // (generated_through only moves once the studio day rolls over, so this saves about once a day.)

  if (changed) save();
  return created;
}
