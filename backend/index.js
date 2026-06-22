require('dotenv').config();

const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const compute = require('./utils/compute');
const { zonedTimeToUtc, utcToZonedTime } = require('date-fns-tz');
const { format } = require('date-fns');

const app = express();
app.use(cors());
app.use(bodyParser.json());

// Initialize Firebase Admin
const hasServiceAccountJson = Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
const hasGoogleCredentials = Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS);

if (hasServiceAccountJson) {
  const svc = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  initializeApp({ credential: cert(svc) });
} else if (hasGoogleCredentials) {
  initializeApp();
} else {
  console.error('Firebase Admin initialization failed: no credentials found.');
  console.error('Set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS before running the backend.');
  process.exit(1);
}

const db = getFirestore();

async function verifyToken(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Missing token' });
  const idToken = auth.split(' ')[1];
  try {
    const decoded = await getAuth().verifyIdToken(idToken);
    req.user = decoded;
    req.user.admin = Boolean(decoded.admin);
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid token', details: err.message });
  }
}

async function loadUserProfile(req, res, next) {
  try {
    const profileSnap = await db.collection('users').doc(req.user.uid).get();
    const profileData = profileSnap.exists ? profileSnap.data() : {};
    req.userProfile = {
      role: profileData.role || (req.user.admin ? 'admin' : 'employee'),
      ...profileData
    };
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

function requireAdmin(req, res, next) {
  if (req.userProfile?.role !== 'admin' && !req.user.admin) return res.status(403).json({ error: 'Admin access required' });
  next();
}

function getLocalDateString(value, timezone) {
  const zoned = utcToZonedTime(value, timezone);
  return format(zoned, 'yyyy-MM-dd');
}

async function fetchPunchesForDate(userId, dateStr, timezone) {
  const dayStartUtc = zonedTimeToUtc(`${dateStr}T00:00:00`, timezone);
  const dayEndUtc = zonedTimeToUtc(`${dateStr}T23:59:59`, timezone);
  const snaps = await db.collection('attendance')
    .where('userId', '==', userId)
    .where('timestamp', '>=', Timestamp.fromDate(dayStartUtc))
    .where('timestamp', '<=', Timestamp.fromDate(dayEndUtc))
    .orderBy('timestamp')
    .get();
  return snaps.docs.map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }));
}

async function recomputeDailySummary(userId, dateStr) {
  const userSnap = await db.collection('users').doc(userId).get();
  if (!userSnap.exists) return null;
  const user = userSnap.data();
  const timezone = user.timezone || 'UTC';
  const punches = await fetchPunchesForDate(userId, dateStr, timezone);
  const summary = compute.computeDailySummary(punches, user.schedule || { start: '09:00', end: '18:00' }, timezone, dateStr);
  await db.collection('dailySummary').doc(`${userId}_${dateStr}`).set({ userId, date: dateStr, ...summary, updatedAt: Timestamp.now() });
  return { userId, date: dateStr, ...summary };
}

async function getOrCreateSummary(userId, dateStr) {
  const docRef = db.collection('dailySummary').doc(`${userId}_${dateStr}`);
  const docSnap = await docRef.get();
  if (docSnap.exists) return docSnap.data();
  return recomputeDailySummary(userId, dateStr);
}

app.post('/api/punch', verifyToken, loadUserProfile, async (req, res) => {
  const uid = req.user.uid;
  const { type } = req.body;
  if (!['IN', 'OUT'].includes(type)) return res.status(400).json({ error: 'type must be IN or OUT' });

  try {
    // include the user's display name at time of punch for easier display
    const displayName = req.userProfile?.name || req.user?.name || uid;
    const docRef = await db.collection('attendance').add({ userId: uid, name: displayName, type, timestamp: Timestamp.now() });

    const timezone = req.userProfile.timezone || 'UTC';
    const nowUtc = new Date();
    const dateStr = getLocalDateString(nowUtc, timezone);
    await recomputeDailySummary(uid, dateStr);

    res.json({ ok: true, id: docRef.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/profile', verifyToken, loadUserProfile, async (req, res) => {
  res.json({ uid: req.user.uid, admin: req.user.admin, ...req.userProfile });
});

app.get('/api/attendance/history', verifyToken, loadUserProfile, async (req, res) => {
  try {
    let attendanceRef = db.collection('attendance');
    if (req.userProfile.role !== 'admin') {
      attendanceRef = attendanceRef.where('userId', '==', req.user.uid);
    } else if (req.query.userId) {
      attendanceRef = attendanceRef.where('userId', '==', req.query.userId);
    }

    const snaps = await attendanceRef.orderBy('timestamp', 'desc').limit(200).get();
      const history = snaps.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          userId: data.userId,
          type: data.type,
          timestamp: data.timestamp.toDate().toISOString()
        };
      });

      // enrich with user names when available
      const userIds = [...new Set(history.map(h => h.userId))].filter(Boolean);
      const users = {};
      await Promise.all(userIds.map(async uid => {
        try {
          const snap = await db.collection('users').doc(uid).get();
          users[uid] = snap.exists ? snap.data().name || uid : uid;
        } catch (e) {
          users[uid] = uid;
        }
      }));

      const historyWithNames = history.map(h => ({ ...h, name: users[h.userId] || h.userId }));
      res.json({ history: historyWithNames });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/dailySummary/today', verifyToken, loadUserProfile, async (req, res) => {
  try {
    const timezone = req.userProfile.timezone || 'UTC';
    const dateStr = getLocalDateString(new Date(), timezone);
    const summary = await getOrCreateSummary(req.user.uid, dateStr);
    res.json(summary || { userId: req.user.uid, date: dateStr, totalWorkedMinutes: 0, regularMinutes: 0, overtimeMinutes: 0, nightDiffMinutes: 0, lateMinutes: 0, undertimeMinutes: 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/dailySummary/:date', verifyToken, loadUserProfile, async (req, res) => {
  try {
    const date = req.params.date;
    const summary = await getOrCreateSummary(req.user.uid, date);
    if (!summary) return res.status(404).json({ error: 'not found' });
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/dailySummary/user/:userId/:date', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const { userId, date } = req.params;
    const summary = await getOrCreateSummary(userId, date);
    if (!summary) return res.status(404).json({ error: 'not found' });
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/dailySummaries', verifyToken, loadUserProfile, async (req, res) => {
  try {
    const userId = req.user.uid;
    const snaps = await db.collection('dailySummary')
      .where('userId', '==', userId)
      .orderBy('date', 'desc')
      .limit(14)
      .get();
    const items = snaps.docs.map(doc => doc.data());
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/punch/:punchId', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  const { punchId } = req.params;
  const { type, timestamp } = req.body;
  if (type && !['IN', 'OUT'].includes(type)) return res.status(400).json({ error: 'type must be IN or OUT' });

  try {
    const punchRef = db.collection('attendance').doc(punchId);
    const punchSnap = await punchRef.get();
    if (!punchSnap.exists) return res.status(404).json({ error: 'Punch not found' });

    const punch = punchSnap.data();
    const userId = punch.userId;
    const userSnap = await db.collection('users').doc(userId).get();
    if (!userSnap.exists) return res.status(404).json({ error: 'User not found' });
    const timezone = userSnap.data().timezone || 'UTC';

    const oldDate = getLocalDateString(punch.timestamp.toDate(), timezone);
    const updateData = {};
    if (type) updateData.type = type;
    if (timestamp) {
      const parsed = new Date(timestamp);
      if (Number.isNaN(parsed.getTime())) return res.status(400).json({ error: 'Invalid timestamp' });
      updateData.timestamp = Timestamp.fromDate(parsed);
    }

    if (Object.keys(updateData).length === 0) return res.status(400).json({ error: 'No updates provided' });
    await punchRef.update(updateData);

    const newDate = updateData.timestamp ? getLocalDateString(new Date(timestamp), timezone) : oldDate;
    await recomputeDailySummary(userId, oldDate);
    if (newDate !== oldDate) await recomputeDailySummary(userId, newDate);

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/reports/daily', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const date = req.query.date;
    if (!date) return res.status(400).json({ error: 'date query is required' });

    let reportQuery = db.collection('dailySummary').where('date', '==', date);
    if (req.query.userId) reportQuery = reportQuery.where('userId', '==', req.query.userId);

    const snaps = await reportQuery.get();
    const summaries = snaps.docs.map(doc => doc.data());
    const userIds = [...new Set(summaries.map(s => s.userId))];
    const users = {};
    await Promise.all(userIds.map(async uid => {
      const snap = await db.collection('users').doc(uid).get();
      users[uid] = snap.exists ? snap.data() : { name: uid };
    }));

    const rows = summaries.map(summary => ({
      ...summary,
      name: users[summary.userId]?.name || 'Unknown'
    }));
    res.json({ rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/reports/weekly', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ error: 'start and end query parameters are required' });
    const snaps = await db.collection('dailySummary')
      .where('date', '>=', start)
      .where('date', '<=', end)
      .get();

    const aggregated = {};
    snaps.docs.forEach(doc => {
      const summary = doc.data();
      const key = summary.userId;
      if (!aggregated[key]) {
        aggregated[key] = { userId: summary.userId, name: '', count: 0, totalWorkedMinutes: 0, regularMinutes: 0, overtimeMinutes: 0, nightDiffMinutes: 0, lateMinutes: 0, undertimeMinutes: 0 };
      }
      const row = aggregated[key];
      row.count += 1;
      row.totalWorkedMinutes += summary.totalWorkedMinutes || 0;
      row.regularMinutes += summary.regularMinutes || 0;
      row.overtimeMinutes += summary.overtimeMinutes || 0;
      row.nightDiffMinutes += summary.nightDiffMinutes || 0;
      row.lateMinutes += summary.lateMinutes || 0;
      row.undertimeMinutes += summary.undertimeMinutes || 0;
    });

    const userIds = Object.keys(aggregated);
    await Promise.all(userIds.map(async uid => {
      const snap = await db.collection('users').doc(uid).get();
      if (snap.exists) aggregated[uid].name = snap.data().name;
    }));

    res.json({ rows: Object.values(aggregated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/users', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const snaps = await db.collection('users').orderBy('name').get();
    res.json({ users: snaps.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log('mini-hcm backend running on', PORT));
