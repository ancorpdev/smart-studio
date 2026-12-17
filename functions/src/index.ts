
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

// Account blocking
export {
  setAccountBlocked,
} from "./account-control.js";

// Invitation creation
export {
  createInvitation,
} from "./invitations.js";

// Invitation redemption
export {
  redeemInvitation,
} from "./invitation-redemption.js";

// Username authentication
export {
  reserveUsername,
  finalizeUsernameRegistration,
  resolveUsernameForLogin,
} from "./username-auth.js";
