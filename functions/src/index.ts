
import { initializeApp } from "firebase-admin/app";
import { setGlobalOptions } from "firebase-functions/v2";

initializeApp();

setGlobalOptions({
  region: "asia-south1",
  maxInstances: 10,
});

// Authentication trigger
export {
  assignDefaultMemberRole,
} from "./auth.js";

// Admin permission management
export {
  updateAdminPermissions,
} from "./permissions.js";
