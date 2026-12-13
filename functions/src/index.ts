
import { initializeApp } from "firebase-admin/app";
import { setGlobalOptions } from "firebase-functions/v2";

initializeApp();

setGlobalOptions({
  region: "asia-south1",
  maxInstances: 10,
});

// Default Member role
export {
  assignDefaultMemberRole,
} from "./auth.js";

// Admin permissions
export {
  updateAdminPermissions,
} from "./permissions.js";

// Secure role management
export {
  updateUserRole,
} from "./roles.js";

// Account blocking and unblocking
export {
  setAccountBlocked,
} from "./account-control.js";
