# Mini HCM — Mini Human Capital Management (Time In/Out)

This repository contains a minimal production-ready HCM time tracking system:

- Backend: Node.js + Express using Firebase Admin to access Firestore and verify Firebase ID tokens.
- Frontend: React with Firebase Authentication (Email/Password) and Firestore for user profile creation.

Features
- Registration & login (Firebase Auth)
- Store user profiles in Firestore with `schedule` and `timezone`
- Punch In / Punch Out buttons (records to `attendance` collection via backend)
- Backend computes daily summary (regular, overtime, night differential, late, undertime) and stores in `dailySummary`

Setup
1. Create a Firebase project and enable Email/Password auth and Firestore.
2. In the project root, install backend dependencies:

```powershell
cd backend
npm install
```

Set service account credentials for the backend. Simplest: set `FIREBASE_SERVICE_ACCOUNT_JSON` env var to the service account JSON string, or set `GOOGLE_APPLICATION_CREDENTIALS` to the file path.

Run backend:

```powershell
npm run dev
```

Frontend
1. In `frontend/src/firebase.js` replace the config with your Firebase web config.
2. Install and run frontend:

```powershell
cd frontend
npm install
npm start
```

Usage
- Register a user with schedule and timezone.
- Use Punch In and Punch Out to create attendance entries.
- Hit "Refresh Summary" to fetch computed daily summary.

Notes
- The backend expects `users/{uid}` documents to contain `schedule: {start: 'HH:mm', end: 'HH:mm'}` and `timezone`.
- Admin features (editing punches, weekly reports) can be added by extending the backend endpoints and adding admin UI.
