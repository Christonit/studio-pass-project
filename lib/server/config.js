// Shared constants and business rules for StudioPass.

export const DISCIPLINES = ['Yoga', 'Pilates', 'HIIT', 'Spin', 'Barre', 'Boxing', 'Strength', 'Dance'];

// "Level" is what the deck calls intensity.
export const LEVELS = ['Beginner', 'Intermediate', 'Advanced'];

// Roles a person can pick when creating an account. Admin accounts are seeded only.
export const SIGNUP_ROLES = ['member', 'instructor'];

// Password of every seeded demo account.
export const DEMO_PASSWORD = 'studiopass';

export const SESSION_COOKIE = 'sp_session';

// Time zone the (all New York) studios run on. Seeded class times like "7:00 AM"
// are in this zone, whatever time zone the server itself runs in (Railway is UTC).
export const STUDIO_TIME_ZONE = 'America/New_York';

export const RULES = {
  // Cancelling (or changing) at least this many hours before class refunds the credits.
  lateCancelHours: 12,
  // Instructors can start marking attendance this many minutes before class.
  attendanceOpensMinutesBefore: 60,
  maxCapacity: 60,
  maxCredits: 20,
  maxWeeklyRepeats: 12,
  // Classes with a weekly schedule always have sessions this many days ahead.
  scheduleAheadDays: 14,
};

// Wrapped so tests can freeze time.
export const clock = {
  now: () => new Date(),
};
