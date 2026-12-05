// Studio wall-clock helpers. Class times like "7:00 AM" are New York times,
// whatever time zone the server itself runs in (Railway is UTC).
import { STUDIO_TIME_ZONE } from './config.js';

const formatters = new Map();
function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(
      timeZone,
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      }),
    );
  }
  return formatters.get(timeZone);
}

/** Calendar date and wall-clock time of an instant in the given time zone. */
export function wallClock(date, timeZone = STUDIO_TIME_ZONE) {
  const parts = formatter(timeZone).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

/**
 * The instant when clocks in `timeZone` read the given date and time.
 * Day overflow is fine (day 32 rolls into the next month), and the second pass
 * corrects for daylight-saving changes between the guess and the answer.
 */
export function zonedDate({ year, month, day, hour = 0, minute = 0 }, timeZone = STUDIO_TIME_ZONE) {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let t = target;
  for (let i = 0; i < 2; i++) {
    const w = wallClock(new Date(t), timeZone);
    t += target - Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  }
  return new Date(t);
}

/** Day of the week (0 = Sunday) of a calendar date; day overflow is fine. */
export const weekdayOf = ({ year, month, day }) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();

const pad = (n) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" of an instant in studio time. */
export function studioDate(date) {
  const w = wallClock(new Date(date));
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** "HH:MM" of an instant in studio time. */
export function studioTime(date) {
  const w = wallClock(new Date(date));
  return `${pad(w.hour)}:${pad(w.minute)}`;
}
