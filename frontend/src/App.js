import React, { useEffect, useState } from 'react';
import Register from './components/Register';
import Login from './components/Login';
import Dashboard from './components/Dashboard';
import { auth } from './firebase';
import { onAuthStateChanged } from 'firebase/auth';

export default function App() {
  const [user, setUser] = useState(null);
  const [view, setView] = useState('login');
  useEffect(() => onAuthStateChanged(auth, u => setUser(u)), []);

  return (
    <div className="app-shell">
      <div className="app-wrapper">
        <header className="app-header">
          <div>
            <h1 className="app-title">Mini HCM</h1>
            <p className="app-subtitle">Employee attendance, time tracking and daily summary dashboard.</p>
          </div>
        </header>

        {!user ? (
          <div className="auth-page">
            {view === 'login' ? (
              <Login onSwitch={() => setView('register')} />
            ) : (
              <Register onSwitch={() => setView('login')} />
            )}
          </div>
        ) : (
          <Dashboard user={user} />
        )}
      </div>
    </div>
  );
}
