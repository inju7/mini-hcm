import React, { useState } from 'react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from '../firebase';

export default function Login({ onSwitch }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);

  async function handle(e) {
    e.preventDefault();
    setStatus('');
    setLoading(true);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      setStatus('Logged in successfully.');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handle} className="card auth-card" style={{ padding: 0 }}>
      <div className="form-field">
        <h3>Login to Mini HCM</h3>
        <p className="notice">Enter your email and password to access attendance tracking.</p>
      </div>

      <div className="form-field">
        <label>Email</label>
        <input value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" />
      </div>

      <div className="form-field">
        <label>Password</label>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="********" />
      </div>

      <button type="submit" disabled={loading}>{loading ? 'Signing in...' : 'Login'}</button>
      {status ? <p className="notice">{status}</p> : null}

      <div className="auth-footer">
        <span>Don’t have an account?</span>
        <button type="button" onClick={onSwitch}>Create one</button>
      </div>
    </form>
  );
}
