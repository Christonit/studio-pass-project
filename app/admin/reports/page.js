'use client';
import { useEffect, useState } from 'react';
import { useAttempt } from '@/components/Providers';
import { DisciplineBadge, Empty, Loading, PageHead } from '@/components/ui';
import { api } from '@/lib/client/api';
import { fmtDate, plural } from '@/lib/client/format';

const PERIODS = [
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
  ['all', 'All time'],
];

const usd = (n) => `$${Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const percent = (n) => (n === null || n === undefined ? '—' : `${Math.round(n)}%`);
const utilization = (spots, capacity) => (capacity ? Math.round((spots / capacity) * 1000) / 10 : null);
const FUNNEL_TONE = { approved: 'var(--success)', pending: 'var(--warn)', rejected: 'var(--danger)' };
const FUNNEL_BADGE = { approved: 'success', pending: 'warn', rejected: 'danger' };

/** Spots-filled bar. The busiest row uses the same orange bar as a "hot" class. */
function BookingMeter({ bookings, max, busiest }) {
  const width = max > 0 ? Math.max(0, Math.min(100, (bookings / max) * 100)) : 0;
  const label = busiest ? `Busiest, ${bookings} spots filled` : `${bookings} spots filled`;
  return (
    <div className={`meter ${busiest ? 'hot' : ''}`} title={label}>
      <div className="bar" role="img" aria-label={label}>
        <i style={{ width: `${width}%` }} />
      </div>
      <span>{bookings}</span>
    </div>
  );
}

function Kpi({ label, value, children }) {
  return (
    <div className="card kpi">
      <span className="kpi-label">{label}</span>
      <strong className="kpi-value">{value}</strong>
      {children && <span className="kpi-sub">{children}</span>}
    </div>
  );
}

/** A thin single-colour meter; orange once it passes the pricing rule's "hot" line. */
function Meter({ value, hot = 80, label, tone }) {
  if (value === null || value === undefined) return <span className="muted">—</span>;
  const width = Math.max(0, Math.min(100, value));
  return (
    <div className={`meter ${!tone && value > hot ? 'hot' : ''}`} title={label}>
      <div className="bar" role="img" aria-label={label ?? `${Math.round(value)}%`}>
        <i style={{ width: `${width}%`, ...(tone ? { background: tone } : {}) }} />
      </div>
      <span>{percent(value)}</span>
    </div>
  );
}

const SIGNALS = {
  raise: ['Raise +1 credit', 'orange'],
  lower: ['Consider −1 credit', 'teal'],
  keep: ['Price looks right', ''],
  wait: ['Needs more sessions', ''],
};
function PricingBadge({ row, rule }) {
  const [label, kind] = SIGNALS[row.pricing.action];
  const recent = row.last_fills_pct.length ? `Last sessions: ${row.last_fills_pct.map((f) => `${f}%`).join(', ')}` : 'No sessions held yet';
  const help =
    row.pricing.action === 'wait'
      ? `${recent}. The rule needs ${rule.streak} sessions in a row.`
      : `${recent}. Rule: over ${rule.hotFill * 100}% full ${rule.streak} times in a row → raise; under ${rule.coldFill * 100}% → lower.`;
  return (
    <span className={`badge ${kind}`} title={help}>
      {label}
    </span>
  );
}

function Section({ title, note, children }) {
  return (
    <section className="report-section">
      <div className="report-section-head">
        <h2>{title}</h2>
        {note && <p className="muted small">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Table({ head, children, empty }) {
  return (
    <div className="card flush">
      <div className="table-wrap">
        <table className="table report-table">
          <thead>
            <tr>
              {head.map(([label, num], i) => (
                <th key={i} className={num ? 'num' : ''}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
        {empty}
      </div>
    </div>
  );
}

export default function AdminReportsPage() {
  const attempt = useAttempt();
  const [days, setDays] = useState('30');
  const [report, setReport] = useState(null);

  useEffect(() => {
    let live = true;
    setReport(null);
    attempt(() => api(`/admin/reports?days=${days}`)).then((r) => live && r && setReport(r));
    return () => {
      live = false;
    };
  }, [days, attempt]);

  const s = report?.summary;
  const flagged = report?.classes.filter((c) => c.pricing.action === 'raise' || c.pricing.action === 'lower') ?? [];
  const maxZipVisits = Math.max(1, ...(report?.member_zips.map((z) => z.visits) ?? [0]));
  const maxDisciplineCredits = Math.max(1, ...(report?.disciplines.map((d) => d.credits) ?? [0]));
  const maxWeekdayBookings = Math.max(1, ...(report?.peak.by_weekday.map((d) => d.bookings) ?? [0]));
  const maxHourBookings = Math.max(1, ...(report?.peak.by_hour.map((h) => h.bookings) ?? [0]));
  const weekdayTotal = report?.peak.by_weekday.reduce((n, d) => n + d.bookings, 0) ?? 0;
  const hourTotal = report?.peak.by_hour.reduce((n, h) => n + h.bookings, 0) ?? 0;
  const originTotal = (report?.origins ?? []).reduce(
    (t, row) => ({
      sessions: t.sessions + row.sessions,
      capacity: t.capacity + row.capacity,
      spots_filled: t.spots_filled + row.spots_filled,
      attended: t.attended + row.attended,
      credits: t.credits + row.credits,
    }),
    { sessions: 0, capacity: 0, spots_filled: 0, attended: 0, credits: 0 },
  );
  const originUtilization = utilization(originTotal.spots_filled, originTotal.capacity);

  return (
    <>
      <PageHead
        eyebrow="Admin"
        title="Reports"
        actions={
          <button className="btn btn-ghost no-print" onClick={() => window.print()}>
            Print / save as PDF
          </button>
        }
      >
        Revenue, class utilization, credits by discipline, peak class times, proposal submissions and demand by ZIP code, straight from the booking data. Pick a period to compare.
      </PageHead>

      <div className="tabs no-print" role="tablist" aria-label="Report period">
        {PERIODS.map(([value, label]) => (
          <button key={value} role="tab" aria-selected={days === value} className={days === value ? 'active' : ''} onClick={() => setDays(value)}>
            {label}
          </button>
        ))}
      </div>

      {!report ? (
        <Loading />
      ) : (
        <>
          <p className="muted small report-period">
            {report.period.label}
            {report.period.from ? ` · ${fmtDate(report.period.from)} to ${fmtDate(report.period.to)}` : ` · up to ${fmtDate(report.period.to)}`}
          </p>

          <div className="kpis">
            <Kpi label="Revenue" value={usd(s.revenue_usd)}>
              {plural(s.packages_sold, 'package')} sold · {s.credits_sold} credits
            </Kpi>
            <Kpi label="Average class fill" value={percent(s.fill_pct)}>
              {s.visits} spots taken across {plural(s.sessions_held, 'session')}
            </Kpi>
            <Kpi label="No-show rate" value={percent(s.no_show_pct)}>
              {s.attended} attended · {s.no_show} no-shows
              {s.unmarked ? ` · ${s.unmarked} awaiting attendance` : ''}
            </Kpi>
            <Kpi label="Credits earned" value={s.credits_earned}>
              {s.active_members} of {s.members} members booked
              {s.late_cancels ? ` · ${plural(s.late_cancels, 'late cancel')}` : ''}
            </Kpi>
            <Kpi label="Unused credits" value={s.unused_credits}>
              ≈ {usd(s.unused_credits_usd)} prepaid, not yet booked
            </Kpi>
          </div>
          {s.sessions_cancelled > 0 && (
            <p className="notice warn" style={{ marginTop: 12 }}>
              {plural(s.sessions_cancelled, 'session')} cancelled by the studio in this period (members were refunded).
            </p>
          )}

          <Section
            title="Class utilization & pricing"
            note={`Held sessions in this period. Pricing check: over ${report.pricing_rule.hotFill * 100}% full ${report.pricing_rule.streak} sessions in a row → raise ${report.pricing_rule.step} credit; under ${report.pricing_rule.coldFill * 100}% → consider lowering. Hover a badge for the numbers.`}
          >
            {flagged.length > 0 && (
              <p className="notice" style={{ marginBottom: 12 }}>
                {plural(flagged.length, 'class')} flagged for a price change: {flagged.map((c) => c.title).join(', ')}.
              </p>
            )}
            <Table
              head={[['Class'], ['Sessions', true], ['Fill'], ['Attended', true], ['No-shows', true], ['Credits', true], ['Price', true], ['Pricing check']]}
            >
              {report.classes.map((c) => (
                <tr key={c.class_id}>
                  <td>
                    <strong>{c.title}</strong>
                    {c.status === 'archived' && <span className="badge" style={{ marginLeft: 6 }}>Archived</span>}
                    <br />
                    <span className="muted small">
                      {c.instructor} · {c.location}
                    </span>
                  </td>
                  <td className="num">{c.sessions}</td>
                  <td>
                    <Meter value={c.fill_pct} label={`${c.taken} of ${c.capacity} spots taken`} />
                  </td>
                  <td className="num">{c.attended}</td>
                  <td className="num">{c.no_show}</td>
                  <td className="num">{c.credits}</td>
                  <td className="num">{c.credit_cost}</td>
                  <td>
                    <PricingBadge row={c} rule={report.pricing_rule} />
                  </td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section
            title="Credits by discipline"
            note="Net credits redeemed on held sessions in this period: credits spent minus refunds. A late cancellation still counts, because those credits were kept."
          >
            <Table
              head={[['Discipline'], ['Sessions', true], ['Spots taken', true], ['Credits', true], ['Share of credits']]}
              empty={!report.disciplines.length && <Empty title="No classes held in this period">Try a longer period.</Empty>}
            >
              {report.disciplines.map((d) => (
                <tr key={d.discipline}>
                  <td>
                    <DisciplineBadge discipline={d.discipline} />
                  </td>
                  <td className="num">{d.sessions}</td>
                  <td className="num">{d.taken}</td>
                  <td className="num">{d.credits}</td>
                  <td>
                    <div className="meter share" title={`${d.credits} of ${s.credits_earned} credits`}>
                      <div className="bar" role="img" aria-label={`${percent(d.share_pct)} of credits redeemed`}>
                        <i style={{ width: `${(d.credits / maxDisciplineCredits) * 100}%` }} />
                      </div>
                      <span>{percent(d.share_pct)}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section
            title="Peak class days and hours"
            note="Spots filled by the day and hour the class starts, in New York time. A 6:30 p.m. class counts toward 6 PM. This is when the class happened, not when the member clicked Book."
          >
            <div className="report-grid">
              <Table head={[['Day'], ['Spots filled']]}>
                {report.peak.by_weekday.map((d) => (
                  <tr key={d.label}>
                    <td>
                      <strong>{d.label}</strong>
                      {d.busiest && (
                        <span className="badge orange" style={{ marginLeft: 8 }}>
                          Busiest
                        </span>
                      )}
                    </td>
                    <td>
                      <BookingMeter bookings={d.bookings} max={maxWeekdayBookings} busiest={d.busiest} />
                    </td>
                  </tr>
                ))}
                <tr className="total-row">
                  <td>Total</td>
                  <td className="num">{weekdayTotal}</td>
                </tr>
              </Table>
              <Table
                head={[['Hour'], ['Spots filled']]}
                empty={!report.peak.by_hour.length && <Empty title="No classes held in this period">Try a longer period.</Empty>}
              >
                {report.peak.by_hour.map((h) => (
                  <tr key={h.hour}>
                    <td>
                      <strong>{h.label}</strong>
                      {h.busiest && (
                        <span className="badge orange" style={{ marginLeft: 8 }}>
                          Busiest
                        </span>
                      )}
                    </td>
                    <td>
                      <BookingMeter bookings={h.bookings} max={maxHourBookings} busiest={h.busiest} />
                    </td>
                  </tr>
                ))}
                <tr className="total-row">
                  <td>Total</td>
                  <td className="num">{hourTotal}</td>
                </tr>
              </Table>
            </div>
          </Section>

          <div className="report-grid">
            <Section title="Revenue by package" note="Simulated credit-package sales in this period.">
              <Table
                head={[['Package'], ['Sold', true], ['Credits', true], ['Revenue', true]]}
                empty={!report.packages.length && <Empty title="No sales in this period">Try a longer period.</Empty>}
              >
                {report.packages.map((p) => (
                  <tr key={p.package_id}>
                    <td>
                      <strong>{p.name}</strong>
                    </td>
                    <td className="num">{p.sold}</td>
                    <td className="num">{p.credits}</td>
                    <td className="num">{usd(p.revenue_usd)}</td>
                  </tr>
                ))}
                {report.packages.length > 1 && (
                  <tr className="total-row">
                    <td>Total</td>
                    <td className="num">{s.packages_sold}</td>
                    <td className="num">{s.credits_sold}</td>
                    <td className="num">{usd(s.revenue_usd)}</td>
                  </tr>
                )}
              </Table>
            </Section>

            <Section title="Studios" note="Held sessions per location.">
              <Table head={[['Studio'], ['Sessions', true], ['Fill'], ['Credits', true]]}>
                {report.studios.map((l) => (
                  <tr key={l.location_id}>
                    <td>
                      <strong>{l.name}</strong>
                      <br />
                      <span className="muted small">{l.zip}</span>
                    </td>
                    <td className="num">{l.sessions}</td>
                    <td>
                      <Meter value={l.fill_pct} label={`${l.taken} of ${l.capacity} spots taken`} />
                    </td>
                    <td className="num">{l.credits}</td>
                  </tr>
                ))}
              </Table>
            </Section>
          </div>

          <Section
            title="Demand by member ZIP code"
            note="Where members live, how often they came to class in this period, and which studio serves that ZIP."
          >
            <Table head={[['Home ZIP'], ['Members', true], ['Visits', true], ['Share of visits'], ['Served by']]}>
              {report.member_zips.map((z) => (
                <tr key={z.zip}>
                  <td>
                    <strong>{z.zip}</strong>
                  </td>
                  <td className="num">{z.members}</td>
                  <td className="num">{z.visits}</td>
                  <td>
                    <div className="meter share" title={`${z.visits} of all visits`}>
                      <div className="bar" role="img" aria-label={`${percent(z.share_pct)} of visits`}>
                        <i style={{ width: `${(z.visits / maxZipVisits) * 100}%` }} />
                      </div>
                      <span>{percent(z.share_pct)}</span>
                    </div>
                  </td>
                  <td>
                    {z.served_by.length ? (
                      z.served_by.join(', ')
                    ) : (
                      <span className="badge warn" title="Members live here but no studio lists this ZIP">
                        No studio nearby
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section title="Instructors" note="Held sessions per instructor in this period.">
            <Table
              head={[['Instructor'], ['Sessions', true], ['Fill'], ['Attended', true], ['No-show rate', true], ['Credits', true]]}
              empty={!report.instructors.length && <Empty title="No classes held in this period" />}
            >
              {report.instructors.map((i) => (
                <tr key={i.email}>
                  <td>
                    <strong>{i.name}</strong>
                  </td>
                  <td className="num">{i.sessions}</td>
                  <td>
                    <Meter value={i.fill_pct} label={`${i.taken} of ${i.capacity} spots taken`} />
                  </td>
                  <td className="num">{i.attended}</td>
                  <td className="num">{percent(i.no_show_pct)}</td>
                  <td className="num">{i.credits}</td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section
            title="Instructor submission funnel"
            note="Proposals submitted in this period, counted from the day the instructor sent them. Approval rate is approved proposals divided by everything submitted, including ones still waiting for review."
          >
            <div className="kpis funnel-kpis" style={{ marginBottom: 16 }}>
              <Kpi label="Submitted" value={report.funnel.submitted} />
              <Kpi label="Approved" value={report.funnel.approved} />
              <Kpi label="Pending" value={report.funnel.pending} />
              <Kpi label="Rejected" value={report.funnel.rejected} />
              <Kpi label="Approval rate" value={percent(report.funnel.approval_rate)} />
            </div>
            <Table head={[['Status'], ['Proposals', true], ['Share of submissions']]}>
              {report.funnel.statuses.map((row) => (
                <tr key={row.status}>
                  <td>
                    <span className={`badge ${FUNNEL_BADGE[row.status]}`}>{row.label}</span>
                  </td>
                  <td className="num">{row.count}</td>
                  <td>
                    <Meter
                      value={row.share_pct}
                      tone={row.share_pct ? FUNNEL_TONE[row.status] : undefined}
                      label={row.share_pct == null ? 'No submissions in this period' : `${row.count} of ${report.funnel.submitted} submitted`}
                    />
                  </td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section
            title="Class performance by scheduling origin"
            note="Spots filled are reserved seats: booked, attended, or no-show. Actual attendance counts only bookings an instructor has marked attended. Credits are the amount kept after refunds, so a late cancellation still counts and a full refund does not."
          >
            <div className="origin-report">
              <Table
                head={[
                  ['Origin'],
                  ['Sessions', true],
                  ['Capacity', true],
                  ['Spots filled', true],
                  ['Attended', true],
                  ['Utilization'],
                  ['Net credits', true],
                ]}
              >
                {report.origins.map((row) => (
                  <tr key={row.origin}>
                    <td>
                      <strong>{row.label}</strong>
                    </td>
                    <td className="num">{row.sessions}</td>
                    <td className="num">{row.capacity}</td>
                    <td className="num">{row.spots_filled}</td>
                    <td className="num">{row.attended}</td>
                    <td>
                      <Meter value={row.utilization_pct} label={row.capacity ? `${row.spots_filled} of ${row.capacity} spots filled` : 'No sessions held'} />
                    </td>
                    <td className="num">{row.credits}</td>
                  </tr>
                ))}
                <tr className="total-row">
                  <td>Total</td>
                  <td className="num">{originTotal.sessions}</td>
                  <td className="num">{originTotal.capacity}</td>
                  <td className="num">{originTotal.spots_filled}</td>
                  <td className="num">{originTotal.attended}</td>
                  <td>
                    <Meter
                      value={originUtilization}
                      label={originTotal.capacity ? `${originTotal.spots_filled} of ${originTotal.capacity} spots filled` : 'No sessions held'}
                    />
                  </td>
                  <td className="num">{originTotal.credits}</td>
                </tr>
              </Table>
            </div>
          </Section>
        </>
      )}
    </>
  );
}
