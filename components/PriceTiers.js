'use client';
// Dynamic pricing: an editor for a class's price tiers ("once N% full, charge X
// credits") with a live per-spot preview, plus helpers to read it from a form.
import { useEffect, useRef, useState } from 'react';
import { credits } from '@/lib/client/format';

const ROWS = 3;
const PCT = 'tier_pct_';
const CREDITS = 'tier_credits_';

/** Tier rows from form values; removes the tier_* keys from `f`. Rows left blank are skipped. */
export function tiersFromForm(f) {
  const tiers = [];
  for (const key of Object.keys(f)) {
    if (!key.startsWith(PCT)) continue;
    const i = key.slice(PCT.length);
    const pct = String(f[key] ?? '').trim();
    const cr = String(f[CREDITS + i] ?? '').trim();
    // Strings go to the server as typed, so a half-filled row gets a clear error there.
    if (pct || cr) tiers.push({ at_percent: pct === '' ? '' : Number(pct), credits: cr === '' ? '' : Number(cr) });
  }
  for (const key of Object.keys(f)) if (key.startsWith(PCT) || key.startsWith(CREDITS)) delete f[key];
  return tiers;
}

/** "50% full → 7 credits · 80% full → 10 credits" */
export const describeTiers = (tiers) => tiers.map((t) => `${t.at_percent}% full → ${credits(t.credits)}`).join(' · ');

/** Price of each spot 1…capacity, grouped: [{ from, to, credits }]. Same rule as the server. */
export function spotPrices(base, tiers, capacity) {
  const sorted = [...tiers].sort((a, b) => a.at_percent - b.at_percent);
  const groups = [];
  for (let spot = 1; spot <= capacity; spot++) {
    const booked = spot - 1;
    let price = base;
    for (const t of sorted) if (booked * 100 >= t.at_percent * capacity) price = t.credits;
    const last = groups.at(-1);
    if (last && last.credits === price) last.to = spot;
    else groups.push({ from: spot, to: spot, credits: price });
  }
  return groups;
}

const whole = (v) => (v === '' || v === undefined ? NaN : Number(v));

/**
 * Tier inputs for a class or proposal form. Uncontrolled like the rest of the
 * form; it reads the form's `capacity`, `credit_cost` and its own fields to
 * preview what each spot will cost.
 */
export function PriceTierFields({ tiers = [], maxCredits = 20 }) {
  const ref = useRef(null);
  const rowCount = Math.max(ROWS, tiers.length);
  const [snap, setSnap] = useState({ capacity: NaN, base: NaN, rows: [] });

  const read = () => {
    const el = ref.current?.form?.elements;
    if (!el) return;
    setSnap({
      capacity: whole(el.capacity?.value),
      base: whole(el.credit_cost?.value),
      rows: Array.from({ length: rowCount }, (_, i) => ({ pct: el[`${PCT}${i}`]?.value ?? '', credits: el[`${CREDITS}${i}`]?.value ?? '' })),
    });
  };

  // Follow everything typed in the same form (capacity and base price live outside this fieldset).
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    read();
    form.addEventListener('input', read);
    return () => form.removeEventListener('input', read);
  }, []);

  const clear = (i) => {
    const el = ref.current.form.elements;
    el[`${PCT}${i}`].value = '';
    el[`${CREDITS}${i}`].value = '';
    read();
  };

  const valid = snap.rows
    .map((r) => ({ at_percent: whole(r.pct), credits: whole(r.credits) }))
    .filter((t) => Number.isInteger(t.at_percent) && t.at_percent >= 1 && t.at_percent <= 99 && Number.isInteger(t.credits) && t.credits >= 1);
  const canPreview = valid.length > 0 && Number.isInteger(snap.capacity) && snap.capacity > 0 && snap.capacity <= 60 && Number.isInteger(snap.base);

  return (
    <fieldset className="field full price-tiers" ref={ref}>
      <span>Dynamic pricing (optional)</span>
      <small>
        Raise the price as a session fills up, e.g. once 50% of spots are booked, charge 7 credits. Each member pays the
        price at the moment they book. Leave blank for a flat price.
      </small>
      <div className="tier-rows">
        {Array.from({ length: rowCount }, (_, i) => {
          const filled = snap.rows[i] && (snap.rows[i].pct !== '' || snap.rows[i].credits !== '');
          return (
            <div className="tier-row" key={i}>
              <input
                className="input"
                type="number"
                name={`${PCT}${i}`}
                min={1}
                max={99}
                placeholder={['50', '80', '90'][i] ?? ''}
                defaultValue={tiers[i]?.at_percent ?? ''}
                aria-label={`Tier ${i + 1}: percent full`}
              />
              <span className="muted small">% full →</span>
              <input
                className="input"
                type="number"
                name={`${CREDITS}${i}`}
                min={1}
                max={maxCredits}
                defaultValue={tiers[i]?.credits ?? ''}
                aria-label={`Tier ${i + 1}: credits`}
              />
              <span className="muted small">credits</span>
              {filled && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => clear(i)} aria-label={`Clear tier ${i + 1}`}>
                  ×
                </button>
              )}
            </div>
          );
        })}
      </div>
      {canPreview && (
        <div className="tier-preview">
          {spotPrices(snap.base, valid, snap.capacity).map((g) => (
            <span key={g.from} className="badge">
              {g.from === g.to ? `Spot ${g.from}` : `Spots ${g.from}–${g.to}`}: {credits(g.credits)}
            </span>
          ))}
        </div>
      )}
    </fieldset>
  );
}
