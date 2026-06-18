// Import only the required functions from their subpaths
const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

// Load your service account JSON file
// Ensure the filename matches your downloaded file exactly!
const serviceAccount = require("./mini-hcm-assessment-firebase-adminsdk-fbsvc-bb324f7cd7.json");

// Initialize the Admin SDK
initializeApp({
  credential: cert(serviceAccount)
});

// Copy this UID from the Authentication tab in your Firebase Console
const targetUid = "bHgBtn8qYNTsJWy2Jrc3xsgobpJ3"; 

// Set the custom admin claim
getAuth().setCustomUserClaims(targetUid, { admin: true })
  .then(() => {
    console.log("User successfully promoted to Admin!");
    process.exit(0);
  })
  .catch((err) => {
    console.error("Error promoting user:", err);
    process.exit(1);
  });
