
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
      targetUid.length > 128 ||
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

    const operationId = await createSecurityOperation({
      actorUid: actor.uid,
      targetUid,
      action: "ROLE_CHANGED",
      details: { newRole: role },
    });

    try {
      await auth.setCustomUserClaims(targetUid, {
        ...target.customClaims,
        role,
        permissions,
      });

      await updateSecurityOperation(
        operationId,
        "claims_updated",
      );

      await auth.revokeRefreshTokens(targetUid);

      await updateSecurityOperation(
        operationId,
        "tokens_revoked",
      );

      await writeAuditLog({
        actorUid: actor.uid,
        targetUid,
        action: "ROLE_CHANGED",
        details: { newRole: role },
      });

      await updateSecurityOperation(
        operationId,
        "audit_written",
      );

      await completeSecurityOperation(operationId);

      return {
        success: true,
        refreshTokenRequired: true,
      };
    } catch (error) {
      try {
        await markSecurityOperationForReview(
          operationId,
          "ROLE_UPDATE_FAILED",
        );
      } catch (trackingError) {
        console.error(
          "Failed to mark role operation for review:",
          trackingError,
        );
      }

      console.error(
        "Role update operation requires review:",
        error,
      );

      throw new HttpsError(
        "internal",
        "Role update requires review. Please contact support.",
      );
    }
  },
);
