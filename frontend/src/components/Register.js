import React, { useState } from 'react';
import { createUserWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { auth, db } from '../firebase';
import { doc, setDoc } from 'firebase/firestore';

export default function Register({ onSwitch }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tz, setTz] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('18:00');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);

  async function handle(e) {
    e.preventDefault();
    setStatus('');
    setLoading(true);
    try {
      const userCred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(userCred.user, { displayName: name });
      await setDoc(doc(db, 'users', userCred.user.uid), {
        name,
        email,
        role: 'employee',
        timezone: tz,
        schedule: { start, end }
      });
      setStatus('Registration successful. You can log in now.');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handle} className="card auth-card" style={{ padding: 0 }}>
      <div className="form-field">
        <h3>Create account</h3>
        <p className="notice">Register to start tracking time in/out and daily attendance summaries.</p>
      </div>
      <div className="form-field">
        <label>Name</label>
        <input placeholder="Name" value={name} onChange={e => setName(e.target.value)} />
      </div>
      <div className="form-field">
        <label>Email</label>
        <input placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} />
      </div>
      <div className="form-field">
        <label>Password</label>
        <input placeholder="Password" type="password" value={password} onChange={e => setPassword(e.target.value)} />
      </div>
      <div className="form-field">
        <label>Timezone</label>
        <input value={tz} onChange={e => setTz(e.target.value)} />
      </div>
      <div className="form-field">
        <label>Shift hours</label>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <input type="time" value={start} onChange={e => setStart(e.target.value)} style={{ flex: 1 }} />
          <input type="time" value={end} onChange={e => setEnd(e.target.value)} style={{ flex: 1 }} />
        </div>
      </div>
      <button type="submit" disabled={loading}>{loading ? 'Creating account...' : 'Create Account'}</button>
      {status ? <p className="notice">{status}</p> : null}
      <div className="auth-footer">
        <span>Already have an account?</span>
        <button type="button" onClick={onSwitch}>Login</button>
      </div>
    </form>
  );
}
