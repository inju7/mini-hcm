const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

const serviceAccount = require("./mini-hcm-assessment-firebase-adminsdk-fbsvc-bb324f7cd7.json");

initializeApp({
  credential: cert(serviceAccount)
});

const targetUid = "bHgBtn8qYNTsJWy2Jrc3xsgobpJ3"; 

getAuth().setCustomUserClaims(targetUid, { admin: true })
  .then(() => {
    console.log("User successfully promoted to Admin!");
    process.exit(0);
  })
  .catch((err) => {
    console.error("Error promoting user:", err);
    process.exit(1);
  });
