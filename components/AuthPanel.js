'use client';
// Sign in / create account. Prototype rules: no email verification, the account
// works as soon as it's created, and the email is the account's id.
import { useEffect, useState } from 'react';
import { api } from '@/lib/client/api';
import { useAttempt } from '@/components/Providers';
import DemoAccounts from '@/components/DemoAccounts';

const HOME = { member: '/member', instructor: '/instructor', admin: '/admin' };

// Full page load so the server layouts see the new session cookie.
const enter = (user) => window.location.assign(HOME[user.role]);

export default function AuthPanel() {
  const [tab, setTab] = useState('signin');
  const [demoUsers, setDemoUsers] = useState(null);
  const [busy, setBusy] = useState(false);
  const attempt = useAttempt();

  useEffect(() => {
    attempt(() => api('/auth/demo-users')).then((u) => setDemoUsers(u ?? []));
  }, [attempt]);

  async function submit(path, body) {
    setBusy(true);
    const user = await attempt(() => api(path, { method: 'POST', body }));
    if (user) enter(user);
    else setBusy(false);
  }

  return (
    <div className="card">
      <div className="tabs auth-tabs" role="tablist">
        <button className={tab === 'signin' ? 'active' : ''} onClick={() => setTab('signin')} role="tab">
          Sign in
        </button>
        <button className={tab === 'signup' ? 'active' : ''} onClick={() => setTab('signup')} role="tab">
          Create account
        </button>
      </div>

      {tab === 'signin' ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            submit('/auth/login', Object.fromEntries(new FormData(e.currentTarget)));
          }}
        >
          <label className="field">
            <span>Email</span>
            <input className="input" type="email" name="email" required autoComplete="email" />
          </label>
          <label className="field">
            <span>Password</span>
            <input className="input" type="password" name="password" required autoComplete="current-password" />
          </label>
          <button className="btn btn-primary" disabled={busy}>
            Sign in
          </button>
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            submit('/auth/signup', Object.fromEntries(new FormData(e.currentTarget)));
          }}
        >
          <p className="muted small">No email verification: your account works as soon as you create it.</p>
          <div className="role-pick">
            <label>
              <input type="radio" name="role" value="member" defaultChecked />
              <span>
                Member<small>Book classes with credits</small>
              </span>
            </label>
            <label>
              <input type="radio" name="role" value="instructor" />
              <span>
                Instructor<small>Propose and teach classes</small>
              </span>
            </label>
          </div>
          <label className="field">
            <span>Full name</span>
            <input className="input" name="name" required minLength={2} autoComplete="name" />
          </label>
          <label className="field">
            <span>Email</span>
            <input className="input" type="email" name="email" required autoComplete="email" />
          </label>
          <label className="field">
            <span>Password</span>
            <input className="input" type="password" name="password" required minLength={4} autoComplete="new-password" />
            <small>At least 4 characters.</small>
          </label>
          <label className="field">
            <span>Home ZIP code</span>
            <input className="input" name="zip" required pattern="\d{5}" inputMode="numeric" maxLength={5} autoComplete="postal-code" />
            <small>Used to show studios near you.</small>
          </label>
          <button className="btn btn-accent" disabled={busy}>
            Create account
          </button>
        </form>
      )}

      <DemoAccounts
        users={demoUsers}
        busy={busy}
        onPick={(u) => submit('/auth/login', { email: u.email, password: u.demo_password })}
      />
    </div>
  );
}
