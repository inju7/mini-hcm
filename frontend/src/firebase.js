import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getAnalytics } from 'firebase/analytics';

// Replace with your Firebase config
const firebaseConfig = {
  apiKey: "AIzaSyAgbVdWiRsnsAhBNG-nHg3H1uIzBDOHfCM",
  authDomain: "mini-hcm-assessment.firebaseapp.com",
  projectId: "mini-hcm-assessment",
  storageBucket: "mini-hcm-assessment.firebasestorage.app",
  messagingSenderId: "232360430881",
  appId: "1:232360430881:web:990d68a2b31618b25b8260",
  measurementId: "G-PN9MQGSP48"
};

const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
export const auth = getAuth(app);
export const db = getFirestore(app);
