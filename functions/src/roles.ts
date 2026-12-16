import { getAuth } from "firebase-admin/auth";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

import { requireSA } from "./security.js";
import { writeAuditLog } from "./audit.js";

const ALLOWED_PERMISSIONS = [
  "upload_materials",
  "manage_quizzes",
  "manage_announcements",
  "manage_upcoming_cards",
  "moderate_community",
] as const;

export const updateUserRole = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const { targetUid, role } = request.data ?? {};

    if (
      typeof targetUid !== "string" ||
      !targetUid.trim() ||
      (role !== "A" && role !== "Member")
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid account or role.",
      );
    }

    if (targetUid === actor.uid) {
      throw new HttpsError(
        "failed-precondition",
        "You cannot change your own role.",
      );
    }

    const auth = getAuth();
    const target = await auth.getUser(targetUid);

    if (target.disabled) {
      throw new HttpsError(
        "failed-precondition",
        "Disabled accounts cannot be modified.",
      );
    }

    if (target.customClaims?.role === "SA") {
      throw new HttpsError(
        "permission-denied",
        "SA accounts cannot be changed here.",
      );
    }

    const existingPermissions =
      target.customClaims?.permissions;

    const permissions =
      role === "A" && Array.isArray(existingPermissions)
        ? existingPermissions.filter(
            (permission): permission is
              (typeof ALLOWED_PERMISSIONS)[number] =>
              typeof permission === "string" &&
              ALLOWED_PERMISSIONS.includes(
                permission as (typeof ALLOWED_PERMISSIONS)[number],
              ),
          )
        : [];

    await auth.setCustomUserClaims(targetUid, {
      ...target.customClaims,
      role,
      permissions,
    });

    await auth.revokeRefreshTokens(targetUid);

    await writeAuditLog({
      actorUid: actor.uid,
      targetUid,
      action: "ROLE_CHANGED",
      details: { newRole: role },
    });

    return {
      success: true,
      refreshTokenRequired: true,
    };
  },
);
