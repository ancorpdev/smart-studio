
import { getAuth } from "firebase-admin/auth";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

import { requireSA } from "./security.js";
import { writeAuditLog } from "./audit.js";
import {
  createSecurityOperation,
  updateSecurityOperation,
  completeSecurityOperation,
  markSecurityOperationForReview,
} from "./security-operations.js";

export const setAccountBlocked = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const { targetUid, blocked } = request.data ?? {};

    if (
      typeof targetUid !== "string" ||
      !targetUid.trim() ||
      targetUid.length > 128 ||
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

    const action = blocked
      ? "ACCOUNT_BLOCKED"
      : "ACCOUNT_UNBLOCKED";

    const operationId = await createSecurityOperation({
      actorUid: actor.uid,
      targetUid,
      action,
      details: { blocked },
    });

    try {
      await auth.updateUser(targetUid, {
        disabled: blocked,
      });

      await updateSecurityOperation(
        operationId,
        "account_updated",
      );

      await auth.revokeRefreshTokens(targetUid);

      await updateSecurityOperation(
        operationId,
        "tokens_revoked",
      );

      await writeAuditLog({
        actorUid: actor.uid,
        targetUid,
        action,
      });

      await updateSecurityOperation(
        operationId,
        "audit_written",
      );

      await completeSecurityOperation(operationId);

      return {
        success: true,
        changed: true,
      };
    } catch (error) {
      try {
        await markSecurityOperationForReview(
          operationId,
          "ACCOUNT_CONTROL_FAILED",
        );
      } catch (trackingError) {
        console.error(
          "Failed to mark account operation for review:",
          trackingError,
        );
      }

      console.error(
        "Account control operation requires review:",
        error,
      );

      throw new HttpsError(
        "internal",
        "Account update requires review. Please contact support.",
      );
    }
  },
);
