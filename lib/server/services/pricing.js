// Credit pricing.
//
// 1. Dynamic pricing by fill (applied live). A class can carry price tiers:
//      price_tiers: [{ at_percent: 50, credits: 7 }, { at_percent: 80, credits: 10 }]
//    meaning "once 50% of a session's spots are booked, the next spots cost 7
//    credits; from 80% on, 10". Below the first tier the class's credit_cost
//    applies. Each booking pays the price at the moment it was made
//    (bookings.credits_spent), and a cancellation that drops the fill below a
//    tier brings the lower price back for the next booking.
//    An admin's per-session credit_override always wins over the tiers.
//
// 2. Rule-based suggestions from history (from the deck): if a class is more
//    than 80% full for three sessions in a row, raise its price by one credit.
//    The mirror rule flags classes that stay under 40% full as candidates for a
//    lower price. These only *suggest* (the admin Reports page shows the flags).

export const PRICING_RULES = {
  hotFill: 0.8, // "more than 80% full"
  coldFill: 0.4, // "less than 40% full"
  streak: 3, // sessions in a row
  step: 1, // credits to add or take off
};

export const MAX_PRICE_TIERS = 5;

/** The tier in force when `booked` of `capacity` spots are taken (integer math, no float drift). */
function tierAt(tiers, booked, capacity) {
  let hit = null;
  for (const t of tiers ?? []) if (booked * 100 >= t.at_percent * capacity) hit = t;
  return hit;
}

/**
 * Price of the next spot in `session` with `booked` spots already taken.
 * Returns { credits, source: 'override' | 'tier' | 'base', tier, next }.
 * `next` is the following tier and how many more bookings reach it, or null.
 */
export function priceQuote(session, cls, booked) {
  const tiers = cls.price_tiers ?? [];
  if (session.credit_override !== null && session.credit_override !== undefined) {
    return { credits: session.credit_override, source: 'override', tier: null, next: null };
  }
  const tier = tierAt(tiers, booked, session.capacity);
  const upcoming = tiers.find((t) => booked * 100 < t.at_percent * session.capacity);
  const next = upcoming
    ? {
        at_percent: upcoming.at_percent,
        credits: upcoming.credits,
        // Bookings still needed before this tier's price applies.
        after_bookings: Math.ceil((upcoming.at_percent * session.capacity) / 100) - booked,
      }
    : null;
  // A tier the session can never reach (it would need every spot) is not "next".
  const reachable = next && booked + next.after_bookings < session.capacity ? next : null;
  return tier
    ? { credits: tier.credits, source: 'tier', tier, next: reachable }
    : { credits: cls.credit_cost, source: 'base', tier: null, next: reachable };
}

export function effectivePrice(session, cls, booked) {
  return priceQuote(session, cls, booked).credits;
}

/**
 * Looks at a class's fill rates (0–1), oldest first, and suggests a price move
 * based on the most recent PRICING_RULES.streak sessions.
 * Returns { action: 'raise' | 'lower' | 'keep' | 'wait', change }.
 */
export function pricingSignal(fills) {
  const { hotFill, coldFill, streak, step } = PRICING_RULES;
  if (fills.length < streak) return { action: 'wait', change: 0 };
  const recent = fills.slice(-streak);
  if (recent.every((f) => f > hotFill)) return { action: 'raise', change: step };
  if (recent.every((f) => f < coldFill)) return { action: 'lower', change: -step };
  return { action: 'keep', change: 0 };
}
