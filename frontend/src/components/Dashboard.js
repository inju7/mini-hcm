import React, { useEffect, useState } from 'react';
import { getAuth, signOut } from 'firebase/auth';
import { format, startOfWeek, addDays } from 'date-fns';
import Punch from './Punch';

const baseUrl = process.env.REACT_APP_API_URL || 'http://localhost:4000';

async function fetchWithAuth(path, options = {}) {
  const token = await getAuth().currentUser.getIdToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) };
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || 'Request failed');
  }
  return response.json();
}

function getDefaultWeeklyRange() {
  const start = startOfWeek(new Date(), { weekStartsOn: 1 });
  const end = addDays(start, 6);
  return { start: format(start, 'yyyy-MM-dd'), end: format(end, 'yyyy-MM-dd') };
}

export default function Dashboard({ user }) {
  const [profile, setProfile] = useState(null);
  const [summary, setSummary] = useState(null);
  const [history, setHistory] = useState([]);
  const [dailyReport, setDailyReport] = useState([]);
  const [weeklyReport, setWeeklyReport] = useState([]);
  const [attendanceList, setAttendanceList] = useState([]);
  const [adminTab, setAdminTab] = useState('daily');
  const [selectedDate, setSelectedDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [weeklyRange, setWeeklyRange] = useState(getDefaultWeeklyRange());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadProfile() {
    const data = await fetchWithAuth('/api/profile');
    setProfile(data);
    return data;
  }

  async function loadSummary() {
    const data = await fetchWithAuth('/api/dailySummary/today');
    setSummary(data);
  }

  async function loadHistory() {
    const data = await fetchWithAuth('/api/attendance/history');
    setHistory(data.history || []);
  }

  async function loadAttendanceList() {
    const data = await fetchWithAuth('/api/attendance/history');
    setAttendanceList(data.history || []);
  }

  async function loadDailyReport(date) {
    const data = await fetchWithAuth(`/api/reports/daily?date=${date}`);
    setDailyReport(data.rows || []);
  }

  async function loadWeeklyReport(start, end) {
    const data = await fetchWithAuth(`/api/reports/weekly?start=${start}&end=${end}`);
    setWeeklyReport(data.rows || []);
  }

  async function refreshAll() {
    setLoading(true);
    setError('');
    try {
      const userProfile = await loadProfile();
      await Promise.all([loadSummary(), loadHistory()]);
      if (userProfile.role === 'admin') {
        await Promise.all([loadDailyReport(selectedDate), loadWeeklyReport(weeklyRange.start, weeklyRange.end), loadAttendanceList()]);
      }
    } catch (err) {
      console.error(err);
      setError(err.message || 'Unable to load dashboard');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { refreshAll(); }, []);

  async function handleDailyReportRefresh() {
    setLoading(true);
    setError('');
    try {
      await loadDailyReport(selectedDate);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleWeeklyReportRefresh() {
    setLoading(true);
    setError('');
    try {
      await loadWeeklyReport(weeklyRange.start, weeklyRange.end);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handlePunchEdit(punchId) {
    const type = window.prompt('Enter new punch type (IN or OUT):');
    if (!type || !['IN', 'OUT'].includes(type.toUpperCase())) return;

    const timestamp = window.prompt('Enter new timestamp (ISO or YYYY-MM-DDTHH:mm:ss), or leave blank to keep current:');
    const body = { type: type.toUpperCase() };
    if (timestamp) body.timestamp = timestamp;

    setLoading(true);
    setError('');
    try {
      await fetchWithAuth(`/api/punch/${punchId}`, { method: 'PUT', body: JSON.stringify(body) });
      await refreshAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function handleLogout() {
    signOut(getAuth());
  }

  const isAdmin = profile?.role === 'admin' || profile?.admin === true;

  return (
    <div className="app-wrapper">
      <div className="app-header">
        <div>
          <h2 className="app-title">Welcome {profile?.name || user.displayName || user.email}</h2>
          <p className="app-subtitle">Your daily attendance summary and punch history.</p>
        </div>
        <div className="topbar-actions">
          <span className="status-pill">{isAdmin ? 'Admin' : 'Employee'}</span>
          <button onClick={handleLogout}>Sign Out</button>
        </div>
      </div>

      <div className="dashboard-grid">
        <section className="card">
          <div className="section-title">
            <div>
              <h3>Time Logging</h3>
              <p className="notice">Punch in and out to record your attendance. Summary updates automatically.</p>
            </div>
            <button onClick={refreshAll}>Refresh</button>
          </div>
          <Punch onPunch={refreshAll} />

          <div className="kpi-grid">
            <div className="kpi-card">
              <p className="kpi-label">Regular hours</p>
              <p className="kpi-value">{summary ? (summary.regularMinutes / 60).toFixed(2) : '--'} hrs</p>
            </div>
            <div className="kpi-card">
              <p className="kpi-label">Overtime</p>
              <p className="kpi-value">{summary ? (summary.overtimeMinutes / 60).toFixed(2) : '--'} hrs</p>
            </div>
            <div className="kpi-card">
              <p className="kpi-label">Night diff</p>
              <p className="kpi-value">{summary ? (summary.nightDiffMinutes / 60).toFixed(2) : '--'} hrs</p>
            </div>
            <div className="kpi-card">
              <p className="kpi-label">Late</p>
              <p className="kpi-value">{summary ? (summary.lateMinutes / 60).toFixed(2) : '--'} hrs</p>
            </div>
            <div className="kpi-card">
              <p className="kpi-label">Undertime</p>
              <p className="kpi-value">{summary ? (summary.undertimeMinutes / 60).toFixed(2) : '--'} hrs</p>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="section-title">
            <div>
              <h3>Daily details</h3>
              <p className="notice">Review your daily summary breakdown and schedule.</p>
            </div>
          </div>
          {summary ? (
            <div>
              <p><strong>Date:</strong> {summary.date}</p>
              <p><strong>Total worked:</strong> {(summary.totalWorkedMinutes / 60).toFixed(2)} hrs</p>
              <p><strong>Regular:</strong> {(summary.regularMinutes / 60).toFixed(2)} hrs</p>
              <p><strong>Overtime:</strong> {(summary.overtimeMinutes / 60).toFixed(2)} hrs</p>
              <p><strong>Night differential:</strong> {(summary.nightDiffMinutes / 60).toFixed(2)} hrs</p>
              <p><strong>Late:</strong> {(summary.lateMinutes / 60).toFixed(2)} hrs</p>
              <p><strong>Undertime:</strong> {(summary.undertimeMinutes / 60).toFixed(2)} hrs</p>
            </div>
          ) : (
            <p className="notice">No daily summary available yet. Punch in or refresh.</p>
          )}
          <div style={{ marginTop: 16 }}>
            <p><strong>Name:</strong> {profile?.name || user.displayName || user.email}</p>
            <p><strong>Email:</strong> {user.email}</p>
            <p><strong>Timezone:</strong> {profile?.timezone || 'UTC'}</p>
            <p><strong>Shift:</strong> {profile?.schedule?.start || '09:00'} - {profile?.schedule?.end || '18:00'}</p>
          </div>
        </section>
      </div>

      <section className="card" style={{ marginTop: 24 }}>
        <div className="section-title">
          <div>
            <h3>Attendance History</h3>
            <p className="notice">Recent punches recorded in the system.</p>
          </div>
        </div>
        {history.length > 0 ? (
          <table className="history-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Type</th>
              </tr>
            </thead>
            <tbody>
              {history.slice(0, 20).map(entry => (
                <tr key={entry.id}>
                  <td>{format(new Date(entry.timestamp), 'yyyy-MM-dd HH:mm:ss')}</td>
                  <td>{entry.type}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="history-empty">No punches have been recorded yet.</div>
        )}
      </section>

      {isAdmin ? (
        <section className="card" style={{ marginTop: 24 }}>
          <div className="section-title">
            <div>
              <h3>Admin reports</h3>
              <p className="notice">View employee daily and weekly attendance metrics.</p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
            <button onClick={() => setAdminTab('daily')} style={{ fontWeight: adminTab === 'daily' ? 700 : 500 }}>Daily report</button>
            <button onClick={() => setAdminTab('weekly')} style={{ fontWeight: adminTab === 'weekly' ? 700 : 500 }}>Weekly report</button>
            <button onClick={() => setAdminTab('punches')} style={{ fontWeight: adminTab === 'punches' ? 700 : 500 }}>Punches</button>
          </div>
          {adminTab === 'daily' ? (
            <div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
                <label>Date</label>
                <input type="date" value={selectedDate} onChange={e => setSelectedDate(e.target.value)} />
                <button onClick={handleDailyReportRefresh}>Load report</button>
              </div>
              {dailyReport.length > 0 ? (
                <table className="history-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Regular</th>
                      <th>OT</th>
                      <th>ND</th>
                      <th>Late</th>
                      <th>Undertime</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyReport.map(row => (
                      <tr key={`${row.userId}_${row.date}`}>
                        <td>{row.name}</td>
                        <td>{(row.regularMinutes / 60).toFixed(2)}</td>
                        <td>{(row.overtimeMinutes / 60).toFixed(2)}</td>
                        <td>{(row.nightDiffMinutes / 60).toFixed(2)}</td>
                        <td>{(row.lateMinutes / 60).toFixed(2)}</td>
                        <td>{(row.undertimeMinutes / 60).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="history-empty">No daily report data available.</div>
              )}
            </div>
          ) : adminTab === 'weekly' ? (
            <div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
                <label>Start</label>
                <input type="date" value={weeklyRange.start} onChange={e => setWeeklyRange(prev => ({ ...prev, start: e.target.value }))} />
                <label>End</label>
                <input type="date" value={weeklyRange.end} onChange={e => setWeeklyRange(prev => ({ ...prev, end: e.target.value }))} />
                <button onClick={handleWeeklyReportRefresh}>Load report</button>
              </div>
              {weeklyReport.length > 0 ? (
                <table className="history-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Days</th>
                      <th>Regular</th>
                      <th>OT</th>
                      <th>ND</th>
                      <th>Late</th>
                      <th>Undertime</th>
                    </tr>
                  </thead>
                  <tbody>
                    {weeklyReport.map(row => (
                      <tr key={row.userId}>
                        <td>{row.name}</td>
                        <td>{row.count}</td>
                        <td>{(row.regularMinutes / 60).toFixed(2)}</td>
                        <td>{(row.overtimeMinutes / 60).toFixed(2)}</td>
                        <td>{(row.nightDiffMinutes / 60).toFixed(2)}</td>
                        <td>{(row.lateMinutes / 60).toFixed(2)}</td>
                        <td>{(row.undertimeMinutes / 60).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="history-empty">No weekly report data available.</div>
              )}
            </div>
          ) : (
            <div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
                <p className="notice">Edit punch records directly in the admin table.</p>
              </div>
              {attendanceList.length > 0 ? (
                <table className="history-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>User ID</th>
                      <th>Type</th>
                      <th>Timestamp</th>
                      <th>Edit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attendanceList.map(entry => (
                      <tr key={entry.id}>
                        <td>{entry.name}</td>
                        <td>{entry.userId}</td>
                        <td>{entry.type}</td>
                        <td>{format(new Date(entry.timestamp), 'yyyy-MM-dd HH:mm:ss')}</td>
                        <td><button onClick={() => handlePunchEdit(entry.id)}>Edit</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="history-empty">No punches available for admin review.</div>
              )}
            </div>
          )}
        </section>
      ) : null}

      {loading ? <p className="notice">Loading...</p> : null}
      {error ? <p className="notice">{error}</p> : null}
    </div>
  );
}
