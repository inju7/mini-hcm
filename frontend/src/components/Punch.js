import React, { useState } from 'react';
import { getAuth } from 'firebase/auth';

export default function Punch({ onPunch }) {
  const [loading, setLoading] = useState(false);
  const baseUrl = process.env.REACT_APP_API_URL || 'http://localhost:4000';

  async function send(type) {
    setLoading(true);
    try {
      const token = await getAuth().currentUser.getIdToken();
      await fetch(`${baseUrl}/api/punch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ type })
      });
      onPunch?.();
    } catch (error) {
      console.error(error);
      alert('Unable to send punch.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <button onClick={() => send('IN')} disabled={loading}>Punch In</button>
      <button onClick={() => send('OUT')} disabled={loading}>Punch Out</button>
    </div>
  );
}
