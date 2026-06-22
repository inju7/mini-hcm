// =========================================================================
// BACKEND SERVER: index.js
// =========================================================================
// This is the core engine (server) of our application. 
// Think of it as a virtual office manager. It runs in the background and processes
// requests from the employee app, such as checking in/out, compiling daily/weekly
// attendance reports, and saving logs to our database (Firebase).
// It acts as the secure middleman between the front UI screen and the database vault.
// =========================================================================

// STEP 1: IMPORT REQUIRED CODE TOOLS (LIBRARIES)
// Load config variables stored in a secret local environment file (.env).
require('dotenv').config();

// Load Express, a tool that lets us build web servers and define API web links (endpoints).
const express = require('express');

// Load Body-Parser, which parses incoming text data (like a checklist in JSON) so the computer can read it.
const bodyParser = require('body-parser');

// Load CORS (Cross-Origin Resource Sharing), which allows our frontend website and backend server to talk to each other safely.
const cors = require('cors');

// Load Firebase Admin tools to interact with our central database and verify user permissions.
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

// Load our custom time calculator engine (from compute.js) to calculate hours, late minutes, etc.
const compute = require('./utils/compute');

// Load timezone conversion helpers.
const { zonedTimeToUtc, utcToZonedTime } = require('date-fns-tz');
const { format, addDays } = require('date-fns');

// STEP 2: SETUP SERVER SETTINGS
// Create the server app instance.
const app = express();

// Tell the server to use CORS (allow requests from the frontend site).
app.use(cors());

// Tell the server to parse data in incoming requests as readable JSON objects automatically.
app.use(bodyParser.json());

// STEP 3: INITIALIZE CONNECTION TO DATABASE (FIREBASE INITIALIZATION)
// We check if the server has the required login keys (service account credentials) loaded in memory.
const hasServiceAccountJson = Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
const hasGoogleCredentials = Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS);

if (hasServiceAccountJson) {
  // If the secret credentials JSON string exists in env, parse and use it.
  const svc = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  initializeApp({ credential: cert(svc) });
} else if (hasGoogleCredentials) {
  // Otherwise, if credentials are set as a file path, load them automatically.
  initializeApp();
} else {
  // If no keys are found, shut down the server because it can't talk to the database.
  console.error('Firebase Admin initialization failed: no credentials found.');
  console.error('Set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS before running the backend.');
  process.exit(1);
}

// Open a handle to Firestore (our database) so we can query and save documents.
const db = getFirestore();

// STEP 4: DEFINE ROUTE MIDDLEWARE (SECURITY CHECKPOINTS)
// Middlewares are like building security guards. They inspect requests before allowing them to run.

/**
 * SECURITY GUARD 1: verifyToken
 * Inspects the request to make sure the user is logged in.
 * 
 * Non-technical: Checks if the user has a valid digital badge (security token) provided by Firebase Auth.
 * If they don't, it blocks them with a "Missing token" or "Invalid token" message.
 */
async function verifyToken(req, res, next) {
  // Extract the "Authorization" header from the request.
  const auth = req.headers.authorization;
  // If the header is missing or doesn't start with "Bearer ", block access.
  if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Missing token' });
  
  // Extract the raw token string (the coded badge).
  const idToken = auth.split(' ')[1];
  try {
    // Ask Firebase if this token is valid, active, and untampered with.
    const decoded = await getAuth().verifyIdToken(idToken);
    // If valid, save the user's login details (user ID, claims) to the request object.
    req.user = decoded;
    // Check if the user is flagged as an administrator.
    req.user.admin = Boolean(decoded.admin);
    // Allow the request to pass to the next step.
    next();
  } catch (err) {
    // If the token is invalid, expired, or faked, block access.
    res.status(401).json({ error: 'Invalid token', details: err.message });
  }
}

/**
 * SECURITY GUARD 2: loadUserProfile
 * Fetches the user's custom settings from the database.
 * 
 * Non-technical: Once verified, this goes to the database, reads the user's profile
 * (name, shift schedule, timezone), and attaches it to the request so other functions can use it.
 */
async function loadUserProfile(req, res, next) {
  try {
    // Go to the 'users' collection in the database and look up this user's unique record.
    const profileSnap = await db.collection('users').doc(req.user.uid).get();
    // If the user record exists, retrieve its data; otherwise, use an empty object.
    const profileData = profileSnap.exists ? profileSnap.data() : {};
    
    // Package the user profile data together and save it in the request.
    req.userProfile = {
      ...profileData,
      // If Firebase Auth says they are an admin, set role to 'admin'; otherwise, fall back to database role or 'employee'.
      role: req.user.admin ? 'admin' : (profileData.role || 'employee')
    };
    // Proceed to the next step.
    next();
  } catch (err) {
    // If a database error occurs, return a server failure response.
    res.status(500).json({ error: err.message });
  }
}

/**
 * SECURITY GUARD 3: requireAdmin
 * Blocks non-admin users from accessing executive features.
 * 
 * Non-technical: Checks if the user is marked as an Admin.
 * If they are just a regular employee, it blocks them with a "Forbidden / Access Denied" message.
 */
function requireAdmin(req, res, next) {
  // If the loaded profile is not an admin and they don't have the admin claim badge, block access.
  if (req.userProfile?.role !== 'admin' && !req.user.admin) return res.status(403).json({ error: 'Admin access required' });
  // If they are an admin, let them through.
  next();
}

// STEP 5: TIME CALCULATION HELPERS

/**
 * HELPER: Split "HH:MM" text into numeric hours and minutes.
 */
function hhmmToParts(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return { h, m };
}

/**
 * HELPER: Determine which workday (shiftDate) a clock-in/out timestamp belongs to.
 * 
 * Non-technical: If an employee's shift is night hours (e.g., 9 PM to 5 AM) and they check in at 1 AM on Friday,
 * it technically belongs to their Thursday shift. This function uses a 6-hour buffer around shift hours
 * to assign the punch to the correct shift date.
 */
function getShiftDate(timestamp, schedule, timezone) {
  // Convert universal timestamp to the employee's local timezone.
  const zoned = utcToZonedTime(timestamp, timezone);
  // Get the default local calendar date (e.g., "2026-06-18").
  const localDateStr = format(zoned, 'yyyy-MM-dd');
  
  // Get scheduled hours (start and end).
  const { h: sh, m: sm } = hhmmToParts(schedule.start || '09:00');
  const { h: eh, m: em } = hhmmToParts(schedule.end || '18:00');
  
  // Calculate yesterday's date too because a late night punch might belong to yesterday's shift.
  const yesterdayDateStr = format(addDays(zoned, -1), 'yyyy-MM-dd');
  const candidates = [yesterdayDateStr, localDateStr];
  
  // Check yesterday's shift schedule and today's shift schedule to see which one this punch falls into.
  for (const dateStr of candidates) {
    const shiftStart = zonedTimeToUtc(`${dateStr}T${String(sh).padStart(2,'0')}:${String(sm).padStart(2,'0')}:00`, timezone);
    let shiftEnd = zonedTimeToUtc(`${dateStr}T${String(eh).padStart(2,'0')}:${String(em).padStart(2,'0')}:00`, timezone);
    if (shiftEnd <= shiftStart) {
      shiftEnd = addDays(shiftEnd, 1);
    }
    
    // We add a 6-hour cushion/buffer before the shift start and after the shift end.
    const bufferMs = 6 * 60 * 60 * 1000;
    const startWithBuffer = shiftStart.getTime() - bufferMs;
    const endWithBuffer = shiftEnd.getTime() + bufferMs;
    
    // If the punch time is inside this buffered shift window, it belongs to this date.
    const tMs = timestamp.getTime();
    if (tMs >= startWithBuffer && tMs <= endWithBuffer) {
      return dateStr;
    }
  }
  
  // Default to today's date if it doesn't match any shift.
  return localDateStr;
}

/**
 * HELPER: Convert date into local timezone calendar string (YYYY-MM-DD).
 */
function getLocalDateString(value, timezone) {
  const zoned = utcToZonedTime(value, timezone);
  return format(zoned, 'yyyy-MM-dd');
}

/**
 * DATABASE HELPER: Fetch all punches for a user on a specific shift date.
 * 
 * Non-technical: Goes into the database and pulls out a list of all check-ins/outs
 * for this employee on this date. If there is an old entry without a designated "shiftDate" field,
 * it falls back to querying by exact calendar timestamps.
 */
async function fetchPunchesForDate(userId, dateStr, timezone) {
  // Query attendance logs where userId matches, and shiftDate matches.
  const snaps = await db.collection('attendance')
    .where('userId', '==', userId)
    .where('shiftDate', '==', dateStr)
    .get();

  // If logs were found, convert them to standard timezone strings and sort them chronologically.
  if (!snaps.empty) {
    return snaps.docs
      .map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }))
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  }

  // FALLBACK (Legacy mode): If shiftDate is missing on old records, query by time boundaries.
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

/**
 * DATABASE HELPER: Recompute Daily Summary
 * 
 * Non-technical: This reads the employee's logs for a given day, runs the math engine (compute.js)
 * to count worked hours, overtime, late minutes, etc., and then writes/updates the result
 * in the database under a table called `dailySummary`.
 * It uses a "transaction" which is like a secure digital lock: it reads and writes in one safe,
 * continuous block to prevent errors if two events happen at the exact same millisecond.
 */
async function recomputeDailySummary(userId, dateStr) {
  const userRef = db.collection('users').doc(userId);
  const summaryRef = db.collection('dailySummary').doc(`${userId}_${dateStr}`);
  
  // Start the transaction (secure step-by-step lock).
  return db.runTransaction(async (transaction) => {
    // 1. Fetch user data (timezone and work shift hours).
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) return null;
    const user = userSnap.data();
    const timezone = user.timezone || 'UTC';
    const schedule = user.schedule || { start: '09:00', end: '18:00' };
    
    // 2. Fetch the user's check-in/out records for this date.
    const attendanceQuery = db.collection('attendance')
      .where('userId', '==', userId)
      .where('shiftDate', '==', dateStr);
      
    const snaps = await transaction.get(attendanceQuery);
    let punches = snaps.docs.map(d => ({ type: d.data().type, timestamp: d.data().timestamp.toDate().toISOString() }));
    
    // 3. Fallback for older database logs.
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
    
    // Sort logs chronologically.
    punches.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    
    // 4. Run the math engine to compute attendance numbers.
    const summary = compute.computeDailySummary(punches, schedule, timezone, dateStr);
    
    // 5. Save/overwrite this summary record in the database.
    const summaryData = { userId, date: dateStr, ...summary, updatedAt: Timestamp.now() };
    transaction.set(summaryRef, summaryData);
    
    return summaryData;
  });
}

/**
 * DATABASE HELPER: Load existing summary, or calculate it if missing.
 */
async function getOrCreateSummary(userId, dateStr) {
  const docRef = db.collection('dailySummary').doc(`${userId}_${dateStr}`);
  const docSnap = await docRef.get();
  // If we already calculated it before, return it immediately to save computer energy.
  if (docSnap.exists) return docSnap.data();
  // Otherwise, calculate it fresh and save it.
  return recomputeDailySummary(userId, dateStr);
}

// STEP 6: API WEB LINKS (ENDPOINTS)
// These define the URLs (web interfaces) our frontend application requests data from.

/**
 * POST /api/punch
 * ACTION: User clicks "Punch In" or "Punch Out".
 * 
 * Non-technical: Saves a new check-in or check-out timestamp in the database,
 * figures out which shift date it belongs to, and triggers a recalculation of hours.
 */
app.post('/api/punch', verifyToken, loadUserProfile, async (req, res) => {
  const uid = req.user.uid; // User ID from logged-in session.
  const { type } = req.body; // IN or OUT.
  
  // Make sure the action is valid.
  if (!['IN', 'OUT'].includes(type)) return res.status(400).json({ error: 'type must be IN or OUT' });

  try {
    const displayName = req.userProfile?.name || req.user?.name || uid;
    const timezone = req.userProfile.timezone || 'UTC';
    const schedule = req.userProfile.schedule || { start: '09:00', end: '18:00' };
    
    const now = new Date(); // Current system time.
    const shiftDate = getShiftDate(now, schedule, timezone);
    const localDate = getLocalDateString(now, timezone);

    // Add attendance log into database attendance records.
    const docRef = await db.collection('attendance').add({ 
      userId: uid, 
      name: displayName, 
      type, 
      timestamp: Timestamp.fromDate(now),
      shiftDate,
      localDate
    });

    // Update the daily summary statistics for this shift date.
    await recomputeDailySummary(uid, shiftDate);

    // Return success to the app screen.
    res.json({ ok: true, id: docRef.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/profile
 * ACTION: Load current employee details.
 * 
 * Non-technical: Grabs logged-in user details to display on screen (name, timezone, shift hours).
 */
app.get('/api/profile', verifyToken, loadUserProfile, async (req, res) => {
  const timezone = req.userProfile.timezone || 'UTC';
  const todayStr = getLocalDateString(new Date(), timezone);
  res.json({ uid: req.user.uid, admin: req.user.admin, today: todayStr, ...req.userProfile });
});

/**
 * GET /api/attendance/history
 * ACTION: Show checklist of recent check-ins/outs on the screen.
 * 
 * Non-technical: Normal employees only see their own history. Admins can see everyone's logs.
 */
app.get('/api/attendance/history', verifyToken, loadUserProfile, async (req, res) => {
  try {
    let attendanceRef = db.collection('attendance');
    
    // Security check: if not admin, restrict database search to their own userId.
    if (req.userProfile.role !== 'admin') {
      attendanceRef = attendanceRef.where('userId', '==', req.user.uid);
    } else if (req.query.userId) {
      // If admin and specific user requested, show that user's logs.
      attendanceRef = attendanceRef.where('userId', '==', req.query.userId);
    }

    // Retrieve up to 200 logs sorted by newest first.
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

    // Match database UIDs to human-readable names.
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

    // Attach human names to attendance records.
    const historyWithNames = history.map(h => ({ ...h, name: users[h.userId] || h.userId }));
    res.json({ history: historyWithNames });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/dailySummary/today
 * ACTION: Load employee dashboard KPIs for today.
 */
app.get('/api/dailySummary/today', verifyToken, loadUserProfile, async (req, res) => {
  try {
    const timezone = req.userProfile.timezone || 'UTC';
    const dateStr = getLocalDateString(new Date(), timezone);
    // Find or compute today's stats.
    const summary = await getOrCreateSummary(req.user.uid, dateStr);
    // Return summary data, or zeroed structure if they haven't punched yet.
    res.json(summary || { userId: req.user.uid, date: dateStr, totalWorkedMinutes: 0, regularMinutes: 0, overtimeMinutes: 0, nightDiffMinutes: 0, lateMinutes: 0, undertimeMinutes: 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/dailySummary/:date
 * ACTION: Load summary for a specific calendar date (e.g., /api/dailySummary/2026-06-18).
 */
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

/**
 * GET /api/dailySummary/user/:userId/:date
 * ACTION: Admin views a specific employee's summary for a specific day.
 */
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

/**
 * GET /api/dailySummaries
 * ACTION: Retrieve the last 14 days of summaries for the employee dashboard chart/list.
 */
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

/**
 * PUT /api/punch/:punchId
 * ACTION: Admin corrects or modifies an employee's check-in/out log.
 * 
 * Non-technical: Sometimes employees forget to check out. An Admin can manually edit
 * the punch time or type. When edited, the system updates the log, recalculates the shift date,
 * and recomputes the worked hours for both the old shift date and the new shift date.
 */
app.put('/api/punch/:punchId', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  const { punchId } = req.params; // ID of log to edit.
  const { type, timestamp } = req.body; // New values to apply.
  
  if (type && !['IN', 'OUT'].includes(type)) return res.status(400).json({ error: 'type must be IN or OUT' });

  try {
    // 1. Find the old punch record.
    const punchRef = db.collection('attendance').doc(punchId);
    const punchSnap = await punchRef.get();
    if (!punchSnap.exists) return res.status(404).json({ error: 'Punch not found' });

    const punch = punchSnap.data();
    const userId = punch.userId;
    
    // 2. Fetch the target user's settings.
    const userSnap = await db.collection('users').doc(userId).get();
    if (!userSnap.exists) return res.status(404).json({ error: 'User not found' });
    
    const user = userSnap.data();
    const timezone = user.timezone || 'UTC';
    const schedule = user.schedule || { start: '09:00', end: '18:00' };

    // Determine the old shift date to know which summary to recompute later.
    const oldShiftDate = punch.shiftDate || getShiftDate(punch.timestamp.toDate(), schedule, timezone);
    const updateData = {};
    if (type) updateData.type = type;
    
    // 3. If the date/time is changed, parse it and update shiftDate assignments.
    if (timestamp) {
      const parsed = new Date(timestamp);
      if (Number.isNaN(parsed.getTime())) return res.status(400).json({ error: 'Invalid timestamp' });
      updateData.timestamp = Timestamp.fromDate(parsed);
      updateData.shiftDate = getShiftDate(parsed, schedule, timezone);
      updateData.localDate = getLocalDateString(parsed, timezone);
    }

    if (Object.keys(updateData).length === 0) return res.status(400).json({ error: 'No updates provided' });
    
    // 4. Update the database record.
    await punchRef.update(updateData);

    // 5. Recompute the daily summary. We calculate the old date (to clear deleted hours)
    // and the new date (to apply new hours).
    const newShiftDate = updateData.shiftDate || oldShiftDate;
    await recomputeDailySummary(userId, oldShiftDate);
    if (newShiftDate !== oldShiftDate) await recomputeDailySummary(userId, newShiftDate);

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/reports/daily
 * ACTION: Admin pulls the daily attendance report.
 * 
 * Non-technical: Searches the database for all summaries matching a specific date,
 * fetches employee names, and packages them in a neat table structure.
 */
app.get('/api/reports/daily', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const date = req.query.date; // E.g., "2026-06-18"
    if (!date) return res.status(400).json({ error: 'date query is required' });

    let reportQuery = db.collection('dailySummary').where('date', '==', date);
    if (req.query.userId) reportQuery = reportQuery.where('userId', '==', req.query.userId);

    const snaps = await reportQuery.get();
    const summaries = snaps.docs.map(doc => doc.data());
    
    // Retrieve human-readable names for all user IDs.
    const userIds = [...new Set(summaries.map(s => s.userId))];
    const users = {};
    await Promise.all(userIds.map(async uid => {
      const snap = await db.collection('users').doc(uid).get();
      users[uid] = snap.exists ? snap.data() : { name: uid };
    }));

    // Attach human names to rows.
    const rows = summaries.map(summary => ({
      ...summary,
      name: users[summary.userId]?.name || 'Unknown'
    }));
    res.json({ rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/reports/weekly
 * ACTION: Admin pulls the weekly attendance report.
 * 
 * Non-technical: Aggregates daily calculations over a date range. Sums up total worked,
 * regular, overtime, late, and undertime minutes for each employee.
 */
app.get('/api/reports/weekly', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const { start, end } = req.query; // Date range boundaries.
    if (!start || !end) return res.status(400).json({ error: 'start and end query parameters are required' });
    
    // Fetch all summaries that fall within the start and end dates.
    const snaps = await db.collection('dailySummary')
      .where('date', '>=', start)
      .where('date', '<=', end)
      .get();

    const aggregated = {};
    
    // Sum up values for each employee.
    snaps.docs.forEach(doc => {
      const summary = doc.data();
      const key = summary.userId;
      if (!aggregated[key]) {
        // Initialize their running totals block if not present.
        aggregated[key] = { userId: summary.userId, name: '', count: 0, totalWorkedMinutes: 0, regularMinutes: 0, overtimeMinutes: 0, nightDiffMinutes: 0, lateMinutes: 0, undertimeMinutes: 0 };
      }
      const row = aggregated[key];
      row.count += 1; // Count shifts worked.
      row.totalWorkedMinutes += summary.totalWorkedMinutes || 0;
      row.regularMinutes += summary.regularMinutes || 0;
      row.overtimeMinutes += summary.overtimeMinutes || 0;
      row.nightDiffMinutes += summary.nightDiffMinutes || 0;
      row.lateMinutes += summary.lateMinutes || 0;
      row.undertimeMinutes += summary.undertimeMinutes || 0;
    });

    // Retrieve human names.
    const userIds = Object.keys(aggregated);
    await Promise.all(userIds.map(async uid => {
      const snap = await db.collection('users').doc(uid).get();
      if (snap.exists) aggregated[uid].name = snap.data().name;
    }));

    // Return the aggregated list of employees.
    res.json({ rows: Object.values(aggregated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/users
 * ACTION: Load complete list of registered users.
 */
app.get('/api/users', verifyToken, loadUserProfile, requireAdmin, async (req, res) => {
  try {
    const snaps = await db.collection('users').orderBy('name').get();
    res.json({ users: snaps.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/health
 * ACTION: Check if server is running.
 */
app.get('/api/health', (req, res) => res.json({ ok: true }));

// STEP 7: START SERVER ON ASSIGNED PORT
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log('mini-hcm backend running on', PORT));
