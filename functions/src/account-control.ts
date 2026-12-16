
import { getAuth } from "firebase-admin/auth";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

import { requireSA } from "./security.js";
import { writeAuditLog } from "./audit.js";

export const setAccountBlocked = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const { targetUid, blocked } = request.data ?? {};

    if (
      typeof targetUid !== "string" ||
      !targetUid.trim() ||
      typeof blocked !== "boolean"
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid account or block status.",
      );
    }

    if (targetUid === actor.uid) {
      throw new HttpsError(
        "failed-precondition",
        "You cannot block your own account.",
      );
    }

    const auth = getAuth();
    const target = await auth.getUser(targetUid);

    if (target.customClaims?.role === "SA") {
      throw new HttpsError(
        "permission-denied",
        "SA accounts cannot be blocked here.",
      );
    }

    if (target.disabled === blocked) {
      return {
        success: true,
        changed: false,
      };
    }

    await auth.updateUser(targetUid, {
      disabled: blocked,
    });

    await auth.revokeRefreshTokens(targetUid);

    await writeAuditLog({
      actorUid: actor.uid,
      targetUid,
      action: blocked
        ? "ACCOUNT_BLOCKED"
        : "ACCOUNT_UNBLOCKED",
    });

    return {
      success: true,
      changed: true,
    };
  },
);
