require('dotenv').config();

const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const compute = require('./utils/compute');
const { zonedTimeToUtc, utcToZonedTime } = require('date-fns-tz');
const { format, addDays } = require('date-fns');

const app = express();
app.use(cors());
app.use(bodyParser.json());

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
      ...profileData,
      role: req.user.admin ? 'admin' : (profileData.role || 'employee')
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

function hhmmToParts(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return { h, m };
}

function getShiftDate(timestamp, schedule, timezone) {
  const zoned = utcToZonedTime(timestamp, timezone);
  const localDateStr = format(zoned, 'yyyy-MM-dd');
  
  const { h: sh, m: sm } = hhmmToParts(schedule.start || '09:00');
  const { h: eh, m: em } = hhmmToParts(schedule.end || '18:00');
  
  const yesterdayDateStr = format(addDays(zoned, -1), 'yyyy-MM-dd');
  const candidates = [yesterdayDateStr, localDateStr];
  
  for (const dateStr of candidates) {
    const shiftStart = zonedTimeToUtc(`${dateStr}T${String(sh).padStart(2,'0')}:${String(sm).padStart(2,'0')}:00`, timezone);
    let shiftEnd = zonedTimeToUtc(`${dateStr}T${String(eh).padStart(2,'0')}:${String(em).padStart(2,'0')}:00`, timezone);
    if (shiftEnd <= shiftStart) {
      shiftEnd = addDays(shiftEnd, 1);
    }
    
    const bufferMs = 6 * 60 * 60 * 1000;
    const startWithBuffer = shiftStart.getTime() - bufferMs;
    const endWithBuffer = shiftEnd.getTime() + bufferMs;
    
    const tMs = timestamp.getTime();
    if (tMs >= startWithBuffer && tMs <= endWithBuffer) {
      return dateStr;
    }
  }
  
  return localDateStr;
}

function getLocalDateString(value, timezone) {
  const zoned = utcToZonedTime(value, timezone);
  return format(zoned, 'yyyy-MM-dd');
}

async function fetchPunchesForDate(userId, dateStr, timezone) {
  const snaps = await db.collection('attendance')
    .where('userId', '==', userId)
    .where('shiftDate', '==', dateStr)
    .get();

  if (!snaps.empty) {
    return snaps.docs
      .map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }))
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  }

  const dayStartUtc = zonedTimeToUtc(`${dateStr}T00:00:00`, timezone);
  const dayEndUtc = zonedTimeToUtc(`${dateStr}T23:59:59`, timezone);
  const legacySnaps = await db.collection('attendance')
    .where('userId', '==', userId)
    .where('timestamp', '>=', Timestamp.fromDate(dayStartUtc))
    .where('timestamp', '<=', Timestamp.fromDate(dayEndUtc))
    .get();

  return legacySnaps.docs
    .map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }))
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
}

async function recomputeDailySummary(userId, dateStr) {
  const userRef = db.collection('users').doc(userId);
  const summaryRef = db.collection('dailySummary').doc(`${userId}_${dateStr}`);
  
  return db.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) return null;
    const user = userSnap.data();
    const timezone = user.timezone || 'UTC';
    const schedule = user.schedule || { start: '09:00', end: '18:00' };
    
    const attendanceQuery = db.collection('attendance')
      .where('userId', '==', userId)
      .where('shiftDate', '==', dateStr);
      
    const snaps = await transaction.get(attendanceQuery);
    let punches = snaps.docs.map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }));
    
    if (punches.length === 0) {
      const dayStartUtc = zonedTimeToUtc(`${dateStr}T00:00:00`, timezone);
      const dayEndUtc = zonedTimeToUtc(`${dateStr}T23:59:59`, timezone);
      const legacyQuery = db.collection('attendance')
        .where('userId', '==', userId)
        .where('timestamp', '>=', Timestamp.fromDate(dayStartUtc))
        .where('timestamp', '<=', Timestamp.fromDate(dayEndUtc));
      const legacySnaps = await transaction.get(legacyQuery);
      punches = legacySnaps.docs.map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }));
    }
    
    punches.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    
    const summary = compute.computeDailySummary(punches, schedule, timezone, dateStr);
    
    const summaryData = { userId, date: dateStr, ...summary, updatedAt: Timestamp.now() };
    transaction.set(summaryRef, summaryData);
    
    return summaryData;
  });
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
    const displayName = req.userProfile?.name || req.user?.name || uid;
    const timezone = req.userProfile.timezone || 'UTC';
    const schedule = req.userProfile.schedule || { start: '09:00', end: '18:00' };
    
    const now = new Date();
    const shiftDate = getShiftDate(now, schedule, timezone);
    const localDate = getLocalDateString(now, timezone);

    const docRef = await db.collection('attendance').add({ 
      userId: uid, 
      name: displayName, 
      type, 
      timestamp: Timestamp.fromDate(now),
      shiftDate,
      localDate
    });

    await recomputeDailySummary(uid, shiftDate);

    res.json({ ok: true, id: docRef.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/profile', verifyToken, loadUserProfile, async (req, res) => {
  const timezone = req.userProfile.timezone || 'UTC';
  const todayStr = getLocalDateString(new Date(), timezone);
  res.json({ uid: req.user.uid, admin: req.user.admin, today: todayStr, ...req.userProfile });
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
    
    const user = userSnap.data();
    const timezone = user.timezone || 'UTC';
    const schedule = user.schedule || { start: '09:00', end: '18:00' };

    const oldShiftDate = punch.shiftDate || getShiftDate(punch.timestamp.toDate(), schedule, timezone);
    const updateData = {};
    if (type) updateData.type = type;
    
    if (timestamp) {
      const parsed = new Date(timestamp);
      if (Number.isNaN(parsed.getTime())) return res.status(400).json({ error: 'Invalid timestamp' });
      updateData.timestamp = Timestamp.fromDate(parsed);
      updateData.shiftDate = getShiftDate(parsed, schedule, timezone);
      updateData.localDate = getLocalDateString(parsed, timezone);
    }

    if (Object.keys(updateData).length === 0) return res.status(400).json({ error: 'No updates provided' });
    
    await punchRef.update(updateData);

    const newShiftDate = updateData.shiftDate || oldShiftDate;
    await recomputeDailySummary(userId, oldShiftDate);
    if (newShiftDate !== oldShiftDate) await recomputeDailySummary(userId, newShiftDate);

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
