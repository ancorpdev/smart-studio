
import { getAuth } from "firebase-admin/auth";
import {
  requireSA,
  AdminPermission,
} from "./security.js";
import { writeAuditLog } from "./audit.js";
import {
  createSecurityOperation,
  updateSecurityOperation,
  completeSecurityOperation,
  markSecurityOperationForReview,
} from "./security-operations.js";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

const ALLOWED_PERMISSIONS: AdminPermission[] = [
  "upload_materials",
  "manage_quizzes",
  "manage_announcements",
  "manage_upcoming_cards",
  "moderate_community",
];

export const updateAdminPermissions = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const { targetUid, permissions } = request.data ?? {};

    if (
      typeof targetUid !== "string" ||
      !targetUid.trim() ||
      targetUid.length > 128 ||
      !Array.isArray(permissions) ||
      !permissions.every(
        (p: unknown) =>
          typeof p === "string" &&
          ALLOWED_PERMISSIONS.includes(
            p as AdminPermission,
          ),
      )
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid account or permissions.",
      );
    }

    if (targetUid === actor.uid) {
      throw new HttpsError(
        "failed-precondition",
        "You cannot change your own permissions.",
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

    if (target.customClaims?.role !== "A") {
      throw new HttpsError(
        "failed-precondition",
        "Target must be an Admin account.",
      );
    }

    const previous = Array.isArray(
      target.customClaims?.permissions,
    )
      ? target.customClaims.permissions.filter(
          (p): p is AdminPermission =>
            typeof p === "string" &&
            ALLOWED_PERMISSIONS.includes(
              p as AdminPermission,
            ),
        )
      : [];

    const updated = [...new Set(permissions)] as AdminPermission[];

    const granted = updated.filter(
      (p) => !previous.includes(p),
    );

    const revoked = previous.filter(
      (p) => !updated.includes(p),
    );

    if (granted.length === 0 && revoked.length === 0) {
      return {
        success: true,
        granted,
        revoked,
        refreshTokenRequired: false,
      };
    }

    const operationId = await createSecurityOperation({
      actorUid: actor.uid,
      targetUid,
      action: "PERMISSIONS_UPDATED",
      details: {
        granted: granted.join(","),
        revoked: revoked.join(","),
      },
    });

    try {
      await auth.setCustomUserClaims(targetUid, {
        ...target.customClaims,
        role: "A",
        permissions: updated,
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

      if (granted.length > 0) {
        await writeAuditLog({
          actorUid: actor.uid,
          targetUid,
          action: "PERMISSION_GRANTED",
          details: {
            permissions: granted.join(","),
          },
        });
      }

      if (revoked.length > 0) {
        await writeAuditLog({
          actorUid: actor.uid,
          targetUid,
          action: "PERMISSION_REVOKED",
          details: {
            permissions: revoked.join(","),
          },
        });
      }

      await updateSecurityOperation(
        operationId,
        "audit_written",
      );

      await completeSecurityOperation(operationId);

      return {
        success: true,
        granted,
        revoked,
        refreshTokenRequired: true,
      };
    } catch (error) {
      try {
        await markSecurityOperationForReview(
          operationId,
          "PERMISSION_UPDATE_FAILED",
        );
      } catch (trackingError) {
        console.error(
          "Failed to mark permission operation for review:",
          trackingError,
        );
      }

      console.error(
        "Permission update requires review:",
        error,
      );

      throw new HttpsError(
        "internal",
        "Permission update requires review. Please contact support.",
      );
    }
  },
);
