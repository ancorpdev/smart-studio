
import { initializeApp } from "firebase-admin/app";
import { setGlobalOptions } from "firebase-functions/v2";

// Initialize Firebase Admin SDK in the trusted backend.
initializeApp();

// Set safe default options for backend functions.
setGlobalOptions({
  region: "asia-south1",
  maxInstances: 10,
});
