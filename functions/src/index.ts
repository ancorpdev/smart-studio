
import { initializeApp } from "firebase-admin/app";
import { setGlobalOptions } from "firebase-functions/v2";

initializeApp();

setGlobalOptions({
  region: "asia-south1",
  maxInstances: 10,
});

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
  registerWithUsername,
  loginWithUsername,
} from "./username-auth.js";

// Password management
export {
  changeMyPassword,
  requestPasswordReset,
  listPasswordResetRequests,
  approvePasswordReset,
  rejectPasswordReset,
} from "./password-management.js";
// Password management
export {
  changeMyPassword,
  requestPasswordReset,
  listPasswordResetRequests,
  approvePasswordReset,
  rejectPasswordReset,
} from "./password-management.js";
