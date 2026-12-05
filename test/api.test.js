// Tests for the business rules and the route-handler wrapper, against the
// in-memory store (never touches data/db.json). Run with `npm test`.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.STUDIOPASS_PERSIST = '0';
const { getDb, resetDb, byId, userByEmail } = await import('../lib/server/db/store.js');
const { clock, DEMO_PASSWORD, DISCIPLINES } = await import('../lib/server/config.js');
const { handler, sessionCookie } = await import('../lib/server/http.js');
const auth = await import('../lib/server/services/auth.js');
const bookings = await import('../lib/server/services/bookings.js');
const credits = await import('../lib/server/services/credits.js');
const catalog = await import('../lib/server/services/catalog.js');
const proposals = await import('../lib/server/services/proposals.js');
const admin = await import('../lib/server/services/admin.js');
const instructor = await import('../lib/server/services/instructor.js');
const reports = await import('../lib/server/services/reports.js');
const { ACTIVE_BOOKING } = await import('../lib/server/services/present.js');
const { pricingSignal } = await import('../lib/server/services/pricing.js');
const seed = await import('../lib/server/db/seed.js');

beforeEach(() => {
  clock.now = () => new Date();
  resetDb();
});

const taylor = () => userByEmail('taylor@example.test');
const casey = () => userByEmail('casey@example.test');
const boss = () => userByEmail('admin@studiopass.test');
const maya = () => userByEmail('maya@studiopass.test');
const ledgerSum = (email) =>
  getDb().credit_transactions.filter((t) => t.member_email === email).reduce((s, t) => s + t.delta, 0);
const rejects = (promise, status) => assert.rejects(promise, (e) => e.status === status);

function openSession({ notBookedBy } = {}) {
  const db = getDb();
  return db.sessions.find((s) => {
    const booked = db.bookings.filter((b) => b.session_id === s.id && b.status !== 'cancelled');
    return (
      s.status === 'scheduled' &&
      byId('classes', s.class_id).status === 'active' &&
      new Date(s.starts_at) - Date.now() > 13 * 3600_000 &&
      booked.length < s.capacity &&
      !booked.some((b) => b.member_email === notBookedBy?.email)
    );
  });
}

// Calls a wrapped handler like Next.js would.
async function call(fn, opts, { method = 'GET', as, body, params = {}, url = 'http://test/api/x' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (as) headers.cookie = sessionCookie(as).split(';')[0];
  const res = await handler(fn, opts)(new Request(url, { method, headers, body: body && JSON.stringify(body) }), {
    params: Promise.resolve(params),
  });
  return { status: res.status, body: await res.json(), setCookie: res.headers.get('set-cookie') };
}

// --- Data -------------------------------------------------------------------

test('seed: users keyed by email, balances match ledger, nothing overbooked', () => {
  const db = getDb();
  assert.ok(db.users.every((u) => u.email && !('id' in u)));
  assert.equal(new Set(db.users.map((u) => u.email)).size, db.users.length);
  for (const m of db.users.filter((u) => u.role === 'member')) assert.equal(m.credits, ledgerSum(m.email));
  for (const s of db.sessions) {
    const taken = db.bookings.filter((b) => b.session_id === s.id && b.status !== 'cancelled').length;
    assert.ok(taken <= s.capacity);
  }
  assert.ok(db.bookings.every((b) => userByEmail(b.member_email)));
});

// --- Accounts -----------------------------------------------------------------

test('sign up works immediately, then login with the same plain-text password', async () => {
  const user = await auth.signup({ name: 'Sam Student', email: 'Sam@School.edu', password: 'pass1234', zip: '10010' });
  assert.equal(user.email, 'sam@school.edu');
  assert.equal(user.role, 'member');
  assert.equal(user.credits, 0);
  assert.equal(user.password, undefined, 'password never returned');
  assert.equal(userByEmail('sam@school.edu').password, 'pass1234');
  const again = await auth.login({ email: 'sam@school.edu', password: 'pass1234' });
  assert.equal(again.email, 'sam@school.edu');
  await rejects(auth.login({ email: 'sam@school.edu', password: 'nope' }), 401);
});

test('duplicate email is rejected; instructors can sign up, admins cannot', async () => {
  await rejects(auth.signup({ name: 'Copy', email: 'taylor@example.test', password: 'pass1234', zip: '10010' }), 409);
  const inst = await auth.signup({ name: 'New Coach', email: 'coach@x.test', password: 'pass1234', zip: '11211', role: 'instructor' });
  assert.equal(inst.role, 'instructor');
  await rejects(auth.signup({ name: 'Sneaky', email: 'boss@x.test', password: 'pass1234', zip: '11211', role: 'admin' }), 400);
});

test('demo accounts sign in with the demo password', async () => {
  const u = await auth.login({ email: 'admin@studiopass.test', password: DEMO_PASSWORD });
  assert.equal(u.role, 'admin');
});

test('handler: session cookie identifies the user, roles are enforced', async () => {
  const me = (opts) => call(({ user }) => ({ email: user.email }), { roles: ['member'] }, opts);
  assert.equal((await me({})).status, 401);
  assert.equal((await me({ as: 'maya@studiopass.test' })).status, 403);
  const ok = await me({ as: 'taylor@example.test' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.email, 'taylor@example.test');
  const err = await call(() => bookings.bookSession(casey(), openSession().id), { roles: ['member'] }, { as: 'casey@example.test' });
  assert.equal(err.status, 402);
  assert.match(err.body.error, /Not enough credits/);
});

// --- Booking + credits ----------------------------------------------------------

test('booking deducts credits; double booking blocked', async () => {
  const me = taylor();
  const s = openSession({ notBookedBy: me });
  const before = me.credits;
  const r = await bookings.bookSession(me, s.id);
  assert.equal(r.balance, before - r.booking.credits_spent);
  assert.equal(r.booking.member_email, me.email);
  assert.equal(me.credits, ledgerSum(me.email));
  await rejects(bookings.bookSession(me, s.id), 409);
});

test('capacity is enforced', async () => {
  const s = openSession();
  s.capacity = getDb().bookings.filter((b) => b.session_id === s.id && b.status !== 'cancelled').length;
  await rejects(bookings.bookSession(taylor(), s.id), 409);
});

test('cannot book two classes that overlap in time', async () => {
  const me = taylor();
  const s1 = openSession({ notBookedBy: me });
  await bookings.bookSession(me, s1.id);
  // A different class starting halfway through s1.
  const cls = getDb().classes.find((c) => c.id !== s1.class_id && c.status === 'active');
  const start = new Date(s1.starts_at).getTime() + 30 * 60_000;
  const s2 = { id: 999_001, class_id: cls.id, starts_at: new Date(start).toISOString(), status: 'scheduled', capacity: 10, credit_override: null };
  getDb().sessions.push(s2);
  await rejects(bookings.bookSession(me, s2.id), 409);

  // Back-to-back is fine.
  const dur = byId('classes', s1.class_id).duration_min;
  s2.starts_at = new Date(new Date(s1.starts_at).getTime() + dur * 60_000).toISOString();
  await bookings.bookSession(me, s2.id);
});

test('seed: no member has overlapping active bookings', () => {
  const db = getDb();
  const span = (b) => {
    const s = byId('sessions', b.session_id);
    const t = new Date(s.starts_at).getTime();
    return [t, t + byId('classes', s.class_id).duration_min * 60_000];
  };
  const active = db.bookings.filter((b) => b.status !== 'cancelled');
  for (const a of active) for (const b of active) {
    if (a.id >= b.id || a.member_email !== b.member_email) continue;
    const [as, ae] = span(a);
    const [bs, be] = span(b);
    assert.ok(!(as < be && bs < ae), `${a.member_email}: bookings ${a.id} and ${b.id} overlap`);
  }
});

test('cancel 12h+ before refunds; late cancel does not', async () => {
  const me = taylor();
  const b1 = await bookings.bookSession(me, openSession({ notBookedBy: me }).id);
  const r1 = await bookings.cancelBooking(me, b1.booking.id);
  assert.equal(r1.refunded, b1.booking.credits_spent);

  const s2 = openSession({ notBookedBy: me });
  const b2 = await bookings.bookSession(me, s2.id);
  clock.now = () => new Date(new Date(s2.starts_at).getTime() - 2 * 3600_000);
  const r2 = await bookings.cancelBooking(me, b2.booking.id);
  assert.equal(r2.refunded, 0);
  assert.equal(me.credits, ledgerSum(me.email));
});

test('change booking moves to another session and settles credits', async () => {
  const me = taylor();
  const s1 = openSession({ notBookedBy: me });
  const b = await bookings.bookSession(me, s1.id);
  const s2 = getDb().sessions.find(
    (s) =>
      s.id !== s1.id &&
      s.status === 'scheduled' &&
      new Date(s.starts_at) > Date.now() + 13 * 3600_000 &&
      !getDb().bookings.some((x) => x.session_id === s.id && x.member_email === me.email && x.status !== 'cancelled') &&
      getDb().bookings.filter((x) => x.session_id === s.id && x.status !== 'cancelled').length < s.capacity,
  );
  const r = await bookings.changeBooking(me, b.booking.id, s2.id);
  assert.equal(r.booking.session.id, s2.id);
  assert.equal(r.previous.status, 'cancelled');
  assert.equal(me.credits, ledgerSum(me.email));
});

test("members cannot touch someone else's booking", async () => {
  const other = getDb().bookings.find((b) => b.member_email !== taylor().email && b.status === 'booked');
  await rejects(bookings.cancelBooking(taylor(), other.id), 403);
});

test('simulated purchase adds credits to the right account', async () => {
  const me = casey();
  await credits.purchasePackage(me, 1);
  assert.equal(me.credits, 5);
  assert.equal(ledgerSum(me.email), 5);
});

test('filter by discipline, level and ZIP tag', async () => {
  const yoga = await catalog.searchSessions({ discipline: 'Yoga', level: 'Beginner' });
  assert.ok(yoga.length && yoga.every((s) => s.class.discipline === 'Yoga' && s.class.level === 'Beginner'));
  const byTag = await catalog.searchSessions({ zip: '11249' });
  assert.ok(byTag.length && byTag.every((s) => s.location.neighborhood === 'Williamsburg'));
});

test('filter by a date range of studio days', async () => {
  const { studioDate } = await import('../lib/server/time.js');
  const all = await catalog.searchSessions({});
  const day = studioDate(all[all.length - 1].starts_at);
  const oneDay = await catalog.searchSessions({ from: day });
  assert.ok(oneDay.length && oneDay.every((s) => studioDate(s.starts_at) === day));
  assert.deepEqual(oneDay, await catalog.searchSessions({ from: day, to: day, days: '1' })); // range wins over days

  const first = studioDate(all[0].starts_at);
  const range = await catalog.searchSessions({ from: first, to: day });
  assert.equal(range.length, all.length);

  await rejects(catalog.searchSessions({ from: day, to: first }), 400);
  await rejects(catalog.searchSessions({ from: '12/25/2026' }), 400);
  assert.equal((await catalog.searchSessions({ from: '2099-01-25' })).length, 0);
});

// --- Proposals + admin ----------------------------------------------------------------

test('proposal flow: new instructor proposes, admin approves into class + sessions', async () => {
  const coach = await auth.signup({ name: 'New Coach', email: 'coach@x.test', password: 'pass', zip: '11211', role: 'instructor' });
  const first = new Date(Date.now() + 3 * 86400_000).toISOString();
  const p = await proposals.createProposal(coach, {
    title: 'Sound Bath Flow', discipline: 'Yoga', level: 'Beginner', location_id: 1,
    duration_min: 60, capacity: 12, credit_cost: 2, first_session_at: first, weekly_repeats: 3,
  });
  assert.equal(p.instructor_email, 'coach@x.test');
  const ok = await proposals.approveProposal(boss(), p.id);
  assert.equal(ok.sessions_created, 3);
  assert.equal(byId('classes', ok.class_id).instructor_email, 'coach@x.test');
  assert.equal(byId('proposals', p.id).reviewed_by, 'admin@studiopass.test');
  await rejects(proposals.rejectProposal(boss(), p.id, { note: 'nope' }), 409);
  assert.equal((await instructor.listMySessions(userByEmail('coach@x.test'))).length, 3);
});

test('reject needs a reason', async () => {
  const pending = getDb().proposals.find((p) => p.status === 'pending');
  await rejects(proposals.rejectProposal(boss(), pending.id, {}), 400);
});

test('admin cancels a session and everyone booked is refunded', async () => {
  const s = getDb().sessions.find(
    (x) => x.status === 'scheduled' && new Date(x.starts_at) > Date.now() && getDb().bookings.some((b) => b.session_id === x.id && b.status === 'booked'),
  );
  const r = await admin.cancelSession(s.id, { reason: 'Burst pipe' });
  assert.ok(r.members_refunded > 0);
  for (const m of getDb().users.filter((u) => u.role === 'member')) assert.equal(m.credits, ledgerSum(m.email));
});

test('admin cannot drop capacity below bookings; can override price', async () => {
  const s = getDb().sessions.find(
    (x) => x.status === 'scheduled' && new Date(x.starts_at) > Date.now() && getDb().bookings.filter((b) => b.session_id === x.id && b.status === 'booked').length >= 2,
  );
  await rejects(admin.updateSession(s.id, { capacity: 1 }), 409);
  assert.equal((await admin.updateSession(s.id, { credit_override: 5 })).credits, 5);
});

test('admin creates a class for an instructor by email', async () => {
  const c = await admin.createClass(boss(), {
    title: 'Dance Cardio', discipline: 'Dance', level: 'Beginner', location_id: 2,
    duration_min: 45, capacity: 20, credit_cost: 2, instructor_email: 'priya@studiopass.test',
  });
  assert.equal(c.instructor.email, 'priya@studiopass.test');
  assert.equal(c.created_by, 'admin@studiopass.test');
  await rejects(admin.createClass(boss(), { ...c, location_id: 2, instructor_email: 'taylor@example.test' }), 400);
});

test('instructor marks attendance only on their own sessions', async () => {
  const me = maya();
  const mine = new Set(getDb().classes.filter((c) => c.instructor_email === me.email).map((c) => c.id));
  const b = getDb().bookings.find((x) => {
    const s = byId('sessions', x.session_id);
    return mine.has(s.class_id) && new Date(s.starts_at) < Date.now() && x.status !== 'cancelled' && s.status === 'scheduled';
  });
  await instructor.markAttendance(me, b.id, 'no_show');
  assert.equal(byId('bookings', b.id).status, 'no_show');
  const notMine = getDb().bookings.find((x) => !mine.has(byId('sessions', x.session_id).class_id));
  await rejects(instructor.markAttendance(me, notMine.id, 'attended'), 403);
});

test('ZIP tags: valid lists saved, bad ZIPs rejected', async () => {
  assert.deepEqual((await admin.updateLocation(1, { zip_tags: '11211, 11222' })).zip_tags, ['11211', '11222']);
  await rejects(admin.updateInstructor('maya@studiopass.test', { zip_tags: ['abc'] }), 400);
});

// --- Reports --------------------------------------------------------------------

test('reports: totals match the raw data', async () => {
  const r = await reports.getReports({ days: 'all' });
  const db = getDb();
  const purchases = db.credit_transactions.filter((t) => t.type === 'purchase');
  assert.equal(r.summary.revenue_usd, purchases.reduce((n, t) => n + t.amount_usd, 0));
  assert.equal(r.summary.credits_sold, purchases.reduce((n, t) => n + t.delta, 0));
  assert.equal(r.summary.unused_credits, db.users.filter((u) => u.role === 'member').reduce((n, u) => n + u.credits, 0));
  // Every breakdown adds back up to the headline numbers.
  const sum = (rows, k) => rows.reduce((n, x) => n + x[k], 0);
  assert.equal(sum(r.classes, 'taken'), r.summary.visits);
  assert.equal(sum(r.disciplines, 'credits'), r.summary.credits_earned);
  assert.equal(sum(r.disciplines, 'taken'), r.summary.visits);
  assert.equal(sum(r.peak.by_weekday, 'bookings'), r.summary.visits);
  assert.equal(sum(r.peak.by_hour, 'bookings'), r.summary.visits);
  assert.equal(sum(r.studios, 'credits'), r.summary.credits_earned);
  assert.equal(sum(r.instructors, 'sessions'), r.summary.sessions_held);
  assert.equal(sum(r.member_zips, 'visits'), r.summary.visits);
  assert.equal(sum(r.packages, 'revenue_usd'), r.summary.revenue_usd);
  assert.ok(r.summary.fill_pct > 0 && r.summary.fill_pct <= 100);
});

// Rebuild net credits from bookings, independent of getReports, for one period.
function creditsByDiscipline(days) {
  const db = getDb();
  const now = clock.now();
  const from = days === 'all' ? null : new Date(now.getTime() - Number(days) * 86400_000);
  const classes = new Map(db.classes.map((c) => [c.id, c]));
  const out = new Map();
  for (const s of db.sessions) {
    const start = new Date(s.starts_at);
    if (s.status !== 'scheduled' || start > now || (from && start < from)) continue;
    const discipline = classes.get(s.class_id).discipline;
    const rows = db.bookings.filter((b) => b.session_id === s.id);
    const cur = out.get(discipline) ?? { sessions: 0, taken: 0, credits: 0 };
    cur.sessions += 1;
    cur.taken += rows.filter((b) => ACTIVE_BOOKING.has(b.status)).length;
    cur.credits += rows.reduce((n, b) => n + b.credits_spent - b.refunded_credits, 0);
    out.set(discipline, cur);
  }
  return out;
}

test('reports: credits redeemed match bookings, grouped by discipline', async () => {
  const share = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
  for (const days of ['7', '30', 'all']) {
    const r = await reports.getReports({ days });
    const expected = creditsByDiscipline(days);
    const total = [...expected.values()].reduce((n, row) => n + row.credits, 0);
    assert.equal(r.disciplines.length, expected.size);
    assert.equal(r.disciplines.reduce((n, d) => n + d.credits, 0), r.summary.credits_earned);
    for (let i = 1; i < r.disciplines.length; i++) {
      assert.ok(r.disciplines[i - 1].credits >= r.disciplines[i].credits);
    }
    for (const row of r.disciplines) {
      assert.ok(DISCIPLINES.includes(row.discipline));
      const exp = expected.get(row.discipline);
      assert.equal(row.sessions, exp.sessions);
      assert.equal(row.taken, exp.taken);
      assert.equal(row.credits, exp.credits);
      assert.equal(row.share_pct, share(exp.credits, total));
    }
  }
  assert.ok((await reports.getReports({ days: 'all' })).disciplines.some((d) => d.credits > 0));
});

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function nyWeekdayHour(iso) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  let hour = Number(parts.find((p) => p.type === 'hour').value);
  if (hour === 24) hour = 0;
  return { weekday: parts.find((p) => p.type === 'weekday').value, hour };
}

const hourLabel = (hour) => (hour === 0 ? '12 AM' : hour === 12 ? '12 PM' : hour < 12 ? `${hour} AM` : `${hour - 12} PM`);

function peakFromSessions(days) {
  const db = getDb();
  const now = clock.now();
  const from = days === 'all' ? null : new Date(now.getTime() - Number(days) * 86400_000);
  const daysCount = new Map(WEEKDAYS.map((label) => [label, 0]));
  const hours = new Map();
  for (const s of db.sessions) {
    const start = new Date(s.starts_at);
    if (s.status !== 'scheduled' || start > now || (from && start < from)) continue;
    const taken = db.bookings.filter((b) => b.session_id === s.id && ACTIVE_BOOKING.has(b.status)).length;
    const { weekday, hour } = nyWeekdayHour(s.starts_at);
    daysCount.set(weekday, daysCount.get(weekday) + taken);
    hours.set(hour, (hours.get(hour) ?? 0) + taken);
  }
  return { daysCount, hours };
}

function assertBusiest(rows) {
  const max = rows.reduce((n, row) => Math.max(n, row.bookings), 0);
  for (const row of rows) assert.equal(row.busiest, max > 0 && row.bookings === max);
}

test('reports: peak times match spots taken at the class start, in New York time', async () => {
  for (const days of ['7', '30', '90', 'all']) {
    const r = await reports.getReports({ days });
    const expected = peakFromSessions(days);
    assert.deepEqual(
      r.peak.by_weekday.map((d) => d.label),
      WEEKDAYS,
    );
    for (const row of r.peak.by_weekday) assert.equal(row.bookings, expected.daysCount.get(row.label));
    assert.equal(
      r.peak.by_weekday.reduce((n, d) => n + d.bookings, 0),
      r.summary.visits,
    );
    assertBusiest(r.peak.by_weekday);

    const hours = [...expected.hours.entries()].sort((a, b) => a[0] - b[0]);
    assert.deepEqual(
      r.peak.by_hour.map((h) => h.hour),
      hours.map(([hour]) => hour),
    );
    for (const row of r.peak.by_hour) {
      assert.equal(row.bookings, expected.hours.get(row.hour));
      assert.equal(row.label, hourLabel(row.hour));
      assert.ok(row.hour >= 0 && row.hour <= 23);
    }
    assert.equal(
      r.peak.by_hour.reduce((n, h) => n + h.bookings, 0),
      r.summary.visits,
    );
    assertBusiest(r.peak.by_hour);
  }

  const before = await reports.getReports({ days: 'all' });
  for (const b of getDb().bookings) b.created_at = '2020-01-06T08:00:00.000Z';
  assert.deepEqual((await reports.getReports({ days: 'all' })).peak, before.peak);
});

test('reports: a known UTC start lands on the New York day and hour', async () => {
  const db = getDb();
  for (const s of db.sessions) s.status = 'cancelled';
  for (const b of db.bookings) b.status = 'cancelled';
  const [evening, early] = db.sessions;
  // Thursday 01:00 UTC is Wednesday 8:00 PM Eastern Standard Time.
  evening.status = 'scheduled';
  evening.starts_at = '2026-01-15T01:00:00.000Z';
  // Sunday 05:30 UTC is Sunday 1:30 AM Eastern Daylight Time, so the hour is 1 AM.
  early.status = 'scheduled';
  early.starts_at = '2026-11-01T05:30:00.000Z';
  const [first, second, third, ignored] = db.bookings;
  first.session_id = evening.id;
  first.status = 'attended';
  first.created_at = '2026-01-12T15:00:00.000Z';
  second.session_id = evening.id;
  second.status = 'booked';
  third.session_id = early.id;
  third.status = 'no_show';
  ignored.session_id = evening.id;
  ignored.status = 'cancelled';

  const peak = (await reports.getReports({ days: 'all' })).peak;
  const day = (label) => peak.by_weekday.find((d) => d.label === label);
  assert.equal(day('Wednesday').bookings, 2);
  assert.equal(day('Wednesday').busiest, true);
  assert.equal(day('Sunday').bookings, 1);
  assert.equal(day('Sunday').busiest, false);
  assert.equal(day('Monday').bookings, 0);
  assert.equal(day('Monday').busiest, false);
  assert.deepEqual(
    peak.by_hour.map(({ hour, label, bookings, busiest }) => ({ hour, label, bookings, busiest })),
    [
      { hour: 1, label: '1 AM', bookings: 1, busiest: false },
      { hour: 20, label: '8 PM', bookings: 2, busiest: true },
    ],
  );
});

test('reports: peak times stay safe with no classes and with empty classes', async () => {
  const db = getDb();
  for (const b of db.bookings) b.status = 'cancelled';
  const quiet = await reports.getReports({ days: 'all' });
  assert.equal(quiet.summary.visits, 0);
  assert.equal(quiet.peak.by_weekday.length, 7);
  assert.ok(quiet.peak.by_weekday.every((d) => d.bookings === 0 && d.busiest === false));
  assert.ok(quiet.peak.by_hour.length > 0);
  assert.ok(quiet.peak.by_hour.every((h) => h.bookings === 0 && h.busiest === false));

  clock.now = () => new Date('2000-01-01T00:00:00Z');
  const empty = await reports.getReports({ days: '30' });
  assert.equal(empty.peak.by_weekday.length, 7);
  assert.ok(empty.peak.by_weekday.every((d) => d.bookings === 0 && d.busiest === false));
  assert.deepEqual(empty.peak.by_hour, []);
  assert.equal(empty.summary.visits, 0);
});

test('reports: discipline breakdown stays safe when nothing was redeemed', async () => {
  const db = getDb();
  for (const b of db.bookings) b.refunded_credits = b.credits_spent;
  const zero = await reports.getReports({ days: 'all' });
  assert.equal(zero.summary.credits_earned, 0);
  assert.ok(zero.disciplines.length > 0);
  assert.ok(zero.disciplines.every((d) => d.credits === 0 && d.share_pct === null && d.sessions > 0));

  clock.now = () => new Date('2000-01-01T00:00:00Z');
  const empty = await reports.getReports({ days: '30' });
  assert.deepEqual(empty.disciplines, []);
  assert.equal(empty.summary.credits_earned, 0);
});

const shareOf = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

function proposalsInPeriod(days) {
  const db = getDb();
  const now = clock.now();
  const from = days === 'all' ? null : new Date(now.getTime() - Number(days) * 86400_000);
  return db.proposals.filter((p) => {
    const created = new Date(p.created_at);
    return created <= now && (!from || created >= from);
  });
}

function heldByOrigin(days) {
  const db = getDb();
  const now = clock.now();
  const from = days === 'all' ? null : new Date(now.getTime() - Number(days) * 86400_000);
  const classes = new Map(db.classes.map((c) => [c.id, c]));
  const out = {
    instructor: { sessions: 0, capacity: 0, spots: 0, attended: 0, credits: 0 },
    admin: { sessions: 0, capacity: 0, spots: 0, attended: 0, credits: 0 },
  };
  for (const s of db.sessions) {
    const start = new Date(s.starts_at);
    if (s.status !== 'scheduled' || start > now || (from && start < from)) continue;
    const key = classes.get(s.class_id)?.proposal_id != null ? 'instructor' : 'admin';
    const rows = db.bookings.filter((b) => b.session_id === s.id);
    const bucket = out[key];
    bucket.sessions += 1;
    bucket.capacity += s.capacity;
    bucket.spots += rows.filter((b) => ACTIVE_BOOKING.has(b.status)).length;
    bucket.attended += rows.filter((b) => b.status === 'attended').length;
    bucket.credits += rows.reduce((n, b) => n + b.credits_spent - b.refunded_credits, 0);
  }
  return out;
}

test('reports: proposal funnel matches submissions in each period', async () => {
  for (const days of ['7', '30', '90', 'all']) {
    const r = await reports.getReports({ days });
    const rows = proposalsInPeriod(days);
    const count = (status) => rows.filter((p) => p.status === status).length;
    assert.equal(r.funnel.submitted, rows.length);
    assert.equal(r.funnel.approved, count('approved'));
    assert.equal(r.funnel.pending, count('pending'));
    assert.equal(r.funnel.rejected, count('rejected'));
    assert.equal(r.funnel.approved + r.funnel.pending + r.funnel.rejected, r.funnel.submitted);
    assert.equal(r.funnel.approval_rate, shareOf(count('approved'), rows.length));
    assert.deepEqual(
      r.funnel.statuses.map((s) => s.status),
      ['approved', 'pending', 'rejected'],
    );
    for (const row of r.funnel.statuses) {
      assert.equal(row.count, count(row.status));
      assert.equal(row.share_pct, shareOf(row.count, rows.length));
    }
  }
  const all = await reports.getReports({ days: 'all' });
  assert.ok(all.funnel.submitted > 0);
  assert.ok(all.funnel.approved > 0 && all.funnel.pending > 0 && all.funnel.rejected > 0);
});

test('reports: funnel and origins stay empty when nothing is in the period', async () => {
  clock.now = () => new Date('2000-01-01T00:00:00Z');
  const empty = await reports.getReports({ days: '30' });
  assert.equal(empty.funnel.submitted, 0);
  assert.equal(empty.funnel.approved, 0);
  assert.equal(empty.funnel.pending, 0);
  assert.equal(empty.funnel.rejected, 0);
  assert.equal(empty.funnel.approval_rate, null);
  assert.ok(empty.funnel.statuses.every((s) => s.count === 0 && s.share_pct === null));
  assert.equal(empty.origins.length, 2);
  assert.ok(empty.origins.every((o) => o.sessions === 0 && o.spots_filled === 0 && o.attended === 0 && o.credits === 0 && o.utilization_pct === null));
});

test('reports: scheduling origin follows proposal_id and reconciles with the summary', async () => {
  for (const days of ['7', '30', '90', 'all']) {
    const r = await reports.getReports({ days });
    const expected = heldByOrigin(days);
    assert.deepEqual(
      r.origins.map((o) => o.origin),
      ['instructor', 'admin'],
    );
    let spots = 0;
    let capacity = 0;
    let credits = 0;
    for (const row of r.origins) {
      const exp = expected[row.origin];
      assert.equal(row.sessions, exp.sessions);
      assert.equal(row.capacity, exp.capacity);
      assert.equal(row.spots_filled, exp.spots);
      assert.equal(row.attended, exp.attended);
      assert.ok(row.attended <= row.spots_filled);
      assert.equal(row.credits, exp.credits);
      assert.equal(row.utilization_pct, shareOf(exp.spots, exp.capacity));
      spots += row.spots_filled;
      capacity += row.capacity;
      credits += row.credits;
    }
    assert.equal(spots, r.summary.visits);
    assert.equal(credits, r.summary.credits_earned);
    assert.equal(shareOf(spots, capacity), r.summary.fill_pct);
  }
  const all = await reports.getReports({ days: 'all' });
  assert.ok(all.origins.every((o) => o.sessions > 0));
});

test('reports: marking attendance raises attendance and leaves spots filled unchanged', async () => {
  const db = getDb();
  const now = clock.now();
  const heldIds = new Set(db.sessions.filter((s) => s.status === 'scheduled' && new Date(s.starts_at) <= now).map((s) => s.id));
  const booking = db.bookings.find((b) => b.status === 'booked' && heldIds.has(b.session_id));
  assert.ok(booking);
  const before = await reports.getReports({ days: 'all' });
  booking.status = 'attended';
  const after = await reports.getReports({ days: 'all' });
  assert.equal(after.summary.attended, before.summary.attended + 1);
  assert.equal(after.summary.visits, before.summary.visits);
  for (const row of after.origins) {
    const prev = before.origins.find((o) => o.origin === row.origin);
    assert.equal(row.spots_filled, prev.spots_filled);
    assert.ok(row.attended <= row.spots_filled);
  }
  assert.equal(
    after.origins.reduce((n, o) => n + o.attended, 0),
    before.origins.reduce((n, o) => n + o.attended, 0) + 1,
  );
});

test('reports: created_by does not change scheduling origin', async () => {
  const db = getDb();
  const before = await reports.getReports({ days: 'all' });
  const proposed = db.classes.find((c) => c.proposal_id != null);
  const scheduled = db.classes.find((c) => c.proposal_id == null);
  assert.ok(proposed && scheduled);
  proposed.created_by = 'admin@studiopass.test';
  scheduled.created_by = 'priya@studiopass.test';
  assert.deepEqual((await reports.getReports({ days: 'all' })).origins, before.origins);
});

test('reports: cancelling instructor sessions zeroes that origin and keeps refunds consistent', async () => {
  const db = getDb();
  const before = await reports.getReports({ days: 'all' });
  const proposedIds = new Set(db.classes.filter((c) => c.proposal_id != null).map((c) => c.id));
  assert.ok(proposedIds.size > 0);
  for (const s of db.sessions) if (proposedIds.has(s.class_id)) s.status = 'cancelled';
  const after = await reports.getReports({ days: 'all' });
  const instructor = after.origins.find((o) => o.origin === 'instructor');
  const adminRow = after.origins.find((o) => o.origin === 'admin');
  assert.equal(instructor.sessions, 0);
  assert.equal(instructor.spots_filled, 0);
  assert.equal(instructor.attended, 0);
  assert.equal(instructor.credits, 0);
  assert.equal(instructor.utilization_pct, null);
  assert.ok(adminRow.sessions > 0);
  assert.equal(
    after.origins.reduce((n, o) => n + o.spots_filled, 0),
    after.summary.visits,
  );
  assert.equal(
    after.origins.reduce((n, o) => n + o.credits, 0),
    after.summary.credits_earned,
  );

  const now = clock.now();
  const heldAdmin = new Set(
    db.sessions
      .filter((s) => s.status === 'scheduled' && new Date(s.starts_at) <= now && !proposedIds.has(s.class_id))
      .map((s) => s.id),
  );
  const kept = db.bookings.find((b) => ACTIVE_BOOKING.has(b.status) && b.credits_spent > 0 && heldAdmin.has(b.session_id));
  assert.ok(kept);
  const spent = kept.credits_spent;
  const spotsBefore = after.summary.visits;
  const creditsBefore = after.summary.credits_earned;
  kept.status = 'cancelled';
  kept.refunded_credits = 0;
  const late = await reports.getReports({ days: 'all' });
  assert.equal(late.summary.visits, spotsBefore - 1);
  assert.equal(late.summary.credits_earned, creditsBefore);
  assert.equal(
    late.origins.reduce((n, o) => n + o.credits, 0),
    late.summary.credits_earned,
  );
  kept.refunded_credits = spent;
  const refunded = await reports.getReports({ days: 'all' });
  assert.equal(refunded.summary.credits_earned, creditsBefore - spent);
  assert.equal(
    refunded.origins.reduce((n, o) => n + o.credits, 0),
    refunded.summary.credits_earned,
  );
});

test('reports: a new purchase shows up as revenue; bad periods are rejected', async () => {
  const before = (await reports.getReports({ days: '7' })).summary.revenue_usd;
  await credits.purchasePackage(casey(), 2);
  const after = await reports.getReports({ days: '7' });
  assert.equal(after.summary.revenue_usd, before + 100);
  assert.equal(after.packages.find((p) => p.package_id === 2).sold, 1);
  await rejects(reports.getReports({ days: '5' }), 400);
});

test('reports: ZIPs with members but no studio are called out', async () => {
  await auth.signup({ name: 'Far Away', email: 'far@x.test', password: 'pass', zip: '90210' });
  const z = (await reports.getReports({ days: '30' })).member_zips.find((x) => x.zip === '90210');
  assert.deepEqual(z.served_by, []);
});

test('pricing rule: >80% full three sessions in a row suggests +1 credit', () => {
  assert.deepEqual(pricingSignal([0.5, 0.85, 0.9, 1]), { action: 'raise', change: 1 });
  assert.equal(pricingSignal([0.9, 0.8, 0.95]).action, 'keep'); // exactly 80% is not "more than"
  assert.equal(pricingSignal([0.3, 0.2, 0.1]).action, 'lower');
  assert.equal(pricingSignal([0.9, 0.9]).action, 'wait');
});

test('seed: class times are New York times even on a UTC server', () => {
  const { buildSeed } = seed;
  const nyTime = (iso) =>
    new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const original = process.env.TZ;
  try {
    for (const tz of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
      process.env.TZ = tz; // like Railway (UTC) vs a laptop in New York
      const db = buildSeed(new Date('2026-11-29T03:30:00Z')); // 10:30 pm in New York, already the 29th in UTC
      const sunrise = db.classes.find((c) => c.title === 'Sunrise Vinyasa');
      const times = db.sessions.filter((s) => s.class_id === sunrise.id).map((s) => nyTime(s.starts_at));
      assert.ok(times.length > 0);
      for (const t of times) assert.match(t, /^(Mon|Wed|Fri) 7:00 AM$/, `server TZ=${tz}`);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

// --- Weekly schedules ---------------------------------------------------------

const schedule = await import('../lib/server/services/schedule.js');
const DAY = 86400_000;
const upcomingOf = (classId) =>
  getDb().sessions.filter((s) => s.class_id === classId && s.status === 'scheduled' && new Date(s.starts_at) > clock.now());
const nyClock = (iso) =>
  new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });

test('schedule: members still see classes weeks after the data was seeded', async () => {
  const later = new Date(Date.now() + 30 * DAY);
  clock.now = () => later;
  assert.equal((await catalog.searchSessions({ days: 7 })).length, 0); // nothing rolled yet
  schedule.rollSessions({ force: true });
  const week = await catalog.searchSessions({ days: 7 });
  assert.ok(week.length >= 8, `expected a full week of classes, got ${week.length}`);
  const sunrise = getDb().classes.find((c) => c.title === 'Sunrise Vinyasa');
  for (const s of upcomingOf(sunrise.id)) assert.match(nyClock(s.starts_at), /^(Mon|Wed|Fri) 7:00 AM$/);
  const last = upcomingOf(sunrise.id).map((s) => s.starts_at).sort().at(-1);
  assert.ok(new Date(last) - later <= 15 * DAY);
});

test('schedule: rolling twice adds nothing and a cancelled session is not put back', async () => {
  const later = new Date(Date.now() + 10 * DAY);
  clock.now = () => later;
  schedule.rollSessions({ force: true });
  const count = getDb().sessions.length;
  assert.equal(schedule.rollSessions({ force: true }), 0);
  assert.equal(getDb().sessions.length, count);
  const next = getDb().sessions.find((s) => new Date(s.starts_at) > later && s.status === 'scheduled');
  await admin.cancelSession(next.id, { reason: 'Studio closed' });
  schedule.rollSessions({ force: true });
  const sameDay = getDb().sessions.filter((s) => s.class_id === next.class_id && s.starts_at === next.starts_at);
  assert.equal(sameDay.length, 1);
  assert.equal(sameDay[0].status, 'cancelled');
});

test('schedule: archived classes stop getting sessions', async () => {
  const sunrise = getDb().classes.find((c) => c.title === 'Sunrise Vinyasa');
  await admin.updateClass(sunrise.id, { status: 'archived' });
  const before = getDb().sessions.filter((s) => s.class_id === sunrise.id).length;
  clock.now = () => new Date(Date.now() + 20 * DAY);
  schedule.rollSessions({ force: true });
  assert.equal(getDb().sessions.filter((s) => s.class_id === sunrise.id).length, before);
});

test('schedule: data saved before schedules existed gets one inferred from its sessions', async () => {
  for (const c of getDb().classes) delete c.schedule;
  const later = new Date(Date.now() + 25 * DAY);
  clock.now = () => later;
  schedule.rollSessions({ force: true });
  const power = getDb().classes.find((c) => c.title === 'Power Flow');
  assert.deepEqual(power.schedule.days, [2, 4, 6]);
  assert.equal(power.schedule.time, '18:30');
  assert.ok(upcomingOf(power.id).length >= 5);
  const barre = getDb().classes.find((c) => c.title === 'Barre Burn'); // came from a 12-week proposal
  assert.match(barre.schedule.until, /^\d{4}-\d{2}-\d{2}$/);
});

test('schedule: admin creates a weekly class and members can book it right away', async () => {
  const c = await admin.createClass(boss(), {
    title: 'Dance Cardio', discipline: 'Dance', level: 'Beginner', location_id: 2,
    duration_min: 45, capacity: 20, credit_cost: 2, instructor_email: 'priya@studiopass.test',
    schedule: { days: [2, 4], time: '19:15' },
  });
  assert.deepEqual(c.schedule, { days: [2, 4], time: '19:15', until: null });
  const found = await catalog.searchSessions({ class_id: c.id, days: 14 });
  assert.ok(found.length >= 3);
  for (const s of found) assert.match(nyClock(s.starts_at), /^(Tue|Thu) 7:15 PM$/);
  await rejects(admin.createClass(boss(), { ...c, location_id: 2, instructor_email: 'priya@studiopass.test', schedule: { days: [], time: '19:15' } }), 400);
  await rejects(admin.createClass(boss(), { ...c, location_id: 2, instructor_email: 'priya@studiopass.test', schedule: { days: [1], time: '25:00' } }), 400);
});

test('schedule: changing the days fills the new days without doubling existing ones', async () => {
  const yin = getDb().classes.find((c) => c.title === 'Restorative Yin'); // Sun + Wed
  await admin.updateClass(yin.id, { schedule: { days: [0, 3, 5], time: '19:30' } });
  const days = upcomingOf(yin.id).map((s) => nyClock(s.starts_at).slice(0, 3));
  assert.ok(days.includes('Fri'));
  const perDay = new Map();
  for (const s of upcomingOf(yin.id)) {
    const d = new Date(s.starts_at).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  assert.ok([...perDay.values()].every((n) => n === 1));
});

test('schedule: an approved proposal runs for the proposed weeks only', async () => {
  const p = getDb().proposals.find((x) => x.status === 'pending');
  const { class_id } = await proposals.approveProposal(boss(), p.id);
  const cls = byId('classes', class_id);
  assert.ok(cls.schedule.until);
  const count = getDb().sessions.filter((s) => s.class_id === class_id).length;
  clock.now = () => new Date(Date.now() + (p.weekly_repeats + 2) * 7 * DAY);
  schedule.rollSessions({ force: true });
  assert.equal(getDb().sessions.filter((s) => s.class_id === class_id).length, count);
});

// --- Dynamic pricing ----------------------------------------------------------

const { migrate, SCHEMA_VERSION } = await import('../lib/server/db/migrations.js');

/** A fresh 10-spot class (5 credits, 7 from 50% full, 10 from 80%) with one session a week out. */
async function tieredSession(tiers = [{ at_percent: 50, credits: 7 }, { at_percent: 80, credits: 10 }]) {
  const c = await admin.createClass(boss(), {
    title: 'Surge Spin', discipline: 'Spin', level: 'Beginner', location_id: 1,
    duration_min: 45, capacity: 10, credit_cost: 5, instructor_email: 'sam@studiopass.test', price_tiers: tiers,
  });
  const s = await admin.addSession(c.id, { starts_at: new Date(Date.now() + 7 * DAY).toISOString() });
  return { c, s };
}

let memberSeq = 0;
async function richMember() {
  memberSeq++;
  await auth.signup({ name: `Rider ${memberSeq}`, email: `rider${memberSeq}@x.test`, password: 'pass', zip: '11211' });
  const u = userByEmail(`rider${memberSeq}@x.test`);
  await credits.purchasePackage(u, getDb().credit_packages.find((p) => p.credits === 40).id);
  return u;
}

test('P-01 dynamic pricing: price changes only once the fill rule is met', async () => {
  const { s } = await tieredSession();
  const paid = [];
  for (let i = 0; i < 10; i++) {
    const m = await richMember();
    const quoted = (await catalog.getSession(s.id)).credits;
    const { booking } = await bookings.bookSession(m, s.id);
    assert.equal(booking.credits_spent, quoted, 'charged what was quoted');
    paid.push(booking.credits_spent);
  }
  // Spots 1–5 below 50% → base 5; spots 6–8 at 50–79% → 7; spots 9–10 at 80%+ → 10.
  assert.deepEqual(paid, [5, 5, 5, 5, 5, 7, 7, 7, 10, 10]);
  for (const m of getDb().users.filter((u) => u.role === 'member')) assert.equal(m.credits, ledgerSum(m.email));
});

test('dynamic pricing: a class with no tiers keeps a flat price at any fill', async () => {
  const { s } = await tieredSession([]);
  const paid = [];
  for (let i = 0; i < 9; i++) paid.push((await bookings.bookSession(await richMember(), s.id)).booking.credits_spent);
  assert.ok(paid.every((p) => p === 5));
});

test('dynamic pricing: a cancellation below the tier brings the lower price back; refunds return what was paid', async () => {
  const { s } = await tieredSession();
  const riders = [];
  for (let i = 0; i < 6; i++) riders.push({ m: await richMember(), b: null });
  for (const r of riders) r.b = (await bookings.bookSession(r.m, s.id)).booking;
  assert.equal((await catalog.getSession(s.id)).credits, 7); // 6/10 booked
  const last = riders.at(-1);
  assert.equal(last.b.credits_spent, 7);
  const res = await bookings.cancelBooking(last.m, last.b.id);
  assert.equal(res.refunded, 7);
  await bookings.cancelBooking(riders[0].m, riders[0].b.id); // 4/10 booked now
  const view = await catalog.getSession(s.id);
  assert.equal(view.credits, 5);
  assert.equal(view.price_source, 'base');
  assert.deepEqual(view.next_price, { at_percent: 50, credits: 7, after_bookings: 1 });
});

test('dynamic pricing: an admin price override wins over the tiers', async () => {
  const { s } = await tieredSession();
  for (let i = 0; i < 8; i++) await bookings.bookSession(await richMember(), s.id);
  assert.equal((await catalog.getSession(s.id)).credits, 10);
  const updated = await admin.updateSession(s.id, { credit_override: 3 });
  assert.equal(updated.credits, 3);
  assert.equal(updated.price_source, 'override');
  assert.equal((await bookings.bookSession(await richMember(), s.id)).booking.credits_spent, 3);
});

test('dynamic pricing: members see the next price step; none past the last reachable tier', async () => {
  const { s } = await tieredSession([{ at_percent: 50, credits: 7 }, { at_percent: 99, credits: 12 }]);
  let view = await catalog.getSession(s.id);
  assert.equal(view.price_source, 'base');
  assert.deepEqual(view.next_price, { at_percent: 50, credits: 7, after_bookings: 5 });
  for (let i = 0; i < 5; i++) await bookings.bookSession(await richMember(), s.id);
  view = await catalog.getSession(s.id);
  assert.equal(view.price_source, 'tier');
  assert.deepEqual(view.price_tier, { at_percent: 50, credits: 7 });
  // 99% of 10 spots needs all 10 booked, which can never be the price of a spot.
  assert.equal(view.next_price, null);
});

test('dynamic pricing: tiers are validated and sorted; editing a class can add or clear them', async () => {
  const base = {
    title: 'Tier Test', discipline: 'HIIT', level: 'Beginner', location_id: 1,
    duration_min: 45, capacity: 10, credit_cost: 2, instructor_email: 'jordan@studiopass.test',
  };
  const bad = [
    [{ at_percent: 100, credits: 5 }], // a full session can't be booked
    [{ at_percent: 0, credits: 5 }],
    [{ at_percent: 50, credits: 0 }],
    [{ at_percent: 50, credits: 21 }],
    [{ at_percent: 50, credits: 3 }, { at_percent: 50, credits: 4 }],
    [{ at_percent: 50.5, credits: 3 }],
    [{ at_percent: '', credits: 3 }],
    Array.from({ length: 6 }, (_, i) => ({ at_percent: 10 + i, credits: 3 })),
    'cheap',
  ];
  for (const price_tiers of bad) await rejects(admin.createClass(boss(), { ...base, price_tiers }), 400);
  const c = await admin.createClass(boss(), { ...base, price_tiers: [{ at_percent: '80', credits: '6' }, { at_percent: 40, credits: 4 }] });
  assert.deepEqual(c.price_tiers, [{ at_percent: 40, credits: 4 }, { at_percent: 80, credits: 6 }]);
  assert.deepEqual((await admin.updateClass(c.id, { title: 'Renamed' })).price_tiers, c.price_tiers, 'untouched when not sent');
  assert.deepEqual((await admin.updateClass(c.id, { price_tiers: [] })).price_tiers, []);
});

test('dynamic pricing: an instructor proposes tiers and the approved class keeps them', async () => {
  const coach = await auth.signup({ name: 'Tier Coach', email: 'tiercoach@x.test', password: 'pass', zip: '11211', role: 'instructor' });
  const price_tiers = [{ at_percent: 50, credits: 3 }, { at_percent: 80, credits: 4 }];
  const p = await proposals.createProposal(coach, {
    title: 'Busy Barre', discipline: 'Barre', level: 'Beginner', location_id: 1, duration_min: 50, capacity: 10, credit_cost: 2,
    first_session_at: new Date(Date.now() + 3 * DAY).toISOString(), weekly_repeats: 2, price_tiers,
  });
  assert.deepEqual(p.price_tiers, price_tiers);
  const { class_id } = await proposals.approveProposal(boss(), p.id);
  assert.deepEqual(byId('classes', class_id).price_tiers, price_tiers);
});

test('migration: data saved before dynamic pricing is upgraded without losing anything', () => {
  const db = structuredClone(getDb());
  delete db.meta.schema_version;
  for (const c of db.classes) delete c.price_tiers;
  for (const p of db.proposals) delete p.price_tiers;
  const before = JSON.stringify({ users: db.users, bookings: db.bookings, sessions: db.sessions, tx: db.credit_transactions });
  assert.deepEqual(migrate(db), [1, 2]);
  assert.equal(db.meta.schema_version, SCHEMA_VERSION);
  assert.ok(db.classes.every((c) => Array.isArray(c.price_tiers)));
  assert.ok(db.proposals.every((p) => Array.isArray(p.price_tiers)));
  assert.equal(JSON.stringify({ users: db.users, bookings: db.bookings, sessions: db.sessions, tx: db.credit_transactions }), before);
  assert.deepEqual(migrate(db), [], 'running again changes nothing');
  // Seeded data already has the latest shape, including the Power Flow demo tiers.
  assert.equal(getDb().meta.schema_version, SCHEMA_VERSION);
  assert.equal(getDb().classes.find((c) => c.title === 'Power Flow').price_tiers.length, 2);
});
