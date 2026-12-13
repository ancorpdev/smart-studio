
import { getAuth } from "firebase-admin/auth";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

import { requireSA } from "./security.js";
import { writeAuditLog } from "./audit.js";

type AssignableRole = "A" | "Member";

export const updateUserRole = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = requireSA(request);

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

    if (target.customClaims?.role === "SA") {
      throw new HttpsError(
        "permission-denied",
        "SA accounts cannot be changed here.",
      );
    }

    await auth.setCustomUserClaims(targetUid, {
      ...target.customClaims,
      role,
      permissions: role === "A"
        ? (Array.isArray(target.customClaims?.permissions)
            ? target.customClaims.permissions
            : [])
        : [],
    });

    await writeAuditLog({
      actorUid: actor.uid,
      targetUid,
      action: "ROLE_CHANGED",
      details: { newRole: role },
    });

    return { success: true };
  },
);
