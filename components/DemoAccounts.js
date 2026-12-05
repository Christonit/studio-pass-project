'use client';
// Floating "Available users" button on the sign-in page. Opens a dialog with the
// seeded demo accounts split by role, searchable, one click to sign in as any of them.
import { useEffect, useMemo, useRef, useState } from 'react';

const TABS = [
  { role: 'member', label: 'Members' },
  { role: 'admin', label: 'Admins' },
  { role: 'instructor', label: 'Instructors' },
];

const initials = (name) =>
  name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2);

const describe = (u) =>
  u.role === 'member'
    ? `${u.credits} credits · ZIP ${u.zip}`
    : u.role === 'instructor'
      ? u.bio
      : 'Approves proposals, manages the schedule';

const matches = (u, q) =>
  !q || [u.name, u.email, u.zip, u.bio].some((v) => v && String(v).toLowerCase().includes(q));

export default function DemoAccounts({ users, busy, onPick }) {
  const ref = useRef(null);
  const searchRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('member');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      searchRef.current?.focus();
    } else if (!open && d.open) d.close();
  }, [open]);

  const byRole = useMemo(() => {
    const out = { member: [], admin: [], instructor: [] };
    for (const u of users ?? []) if (out[u.role] && matches(u, q)) out[u.role].push(u);
    return out;
  }, [users, q]);

  const list = byRole[tab];
  const password = users?.[0]?.demo_password;
  const raised = process.env.NODE_ENV === 'development'; // clear the dev annotation toolbar

  return (
    <>
      <button
        type="button"
        className={`fab${raised ? ' fab-raised' : ''}`}
        aria-label="Available users"
        data-tooltip="Available users"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      </button>

      <dialog
        ref={ref}
        className="dialog demo-dialog"
        aria-labelledby="demo-dialog-title"
        onClose={() => setOpen(false)}
        onClick={(e) => e.target === e.currentTarget && setOpen(false)}
      >
        <header className="demo-dialog-head">
          <div>
            <h2 id="demo-dialog-title">Available users</h2>
            <p className="muted small">
              Click an account to sign in{password ? (
                <>
                  {' '}· password <b>{password}</b>
                </>
              ) : null}
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => setOpen(false)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="demo-dialog-controls">
          <div className="tabs auth-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.role}
                type="button"
                role="tab"
                aria-selected={tab === t.role}
                className={tab === t.role ? 'active' : ''}
                onClick={() => setTab(t.role)}
              >
                {t.label}
                <span className="count">{byRole[t.role].length}</span>
              </button>
            ))}
          </div>
          <input
            ref={searchRef}
            className="input"
            type="search"
            placeholder="Filter by name, email or ZIP"
            aria-label="Filter accounts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="demo-dialog-body" role="tabpanel">
          {!users ? (
            <p className="loading">Loading demo accounts…</p>
          ) : list.length === 0 ? (
            <p className="muted small demo-empty">
              {q ? `No ${TABS.find((t) => t.role === tab).label.toLowerCase()} match “${query.trim()}”.` : 'No accounts.'}
            </p>
          ) : (
            <div className="demo-users">
              {list.map((u) => (
                <button key={u.email} type="button" className="demo-user" disabled={busy} onClick={() => onPick(u)}>
                  <span className="avatar">{initials(u.name)}</span>
                  <span className="info">
                    <strong>{u.name}</strong>
                    <span>
                      {u.email} · {describe(u)}
                    </span>
                  </span>
                  <span className="muted small">→</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </dialog>
    </>
  );
}
