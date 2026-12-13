import { getAuth } from "firebase-admin/auth";
import { requireSA, AdminPermission } from "./security.js";
import { writeAuditLog } from "./audit.js";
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
    const actor = requireSA(request);
    const { targetUid, permissions } = request.data ?? {};

    if (
      typeof targetUid !== "string" ||
      !Array.isArray(permissions) ||
      !permissions.every(
        (p: unknown) =>
          typeof p === "string" &&
          ALLOWED_PERMISSIONS.includes(p as AdminPermission),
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
        "Use the dedicated SA account controls.",
      );
    }

    const target = await getAuth().getUser(targetUid);

    if (target.customClaims?.role !== "A") {
      throw new HttpsError(
        "failed-precondition",
        "Target must be an Admin account.",
      );
    }

    await getAuth().setCustomUserClaims(targetUid, {
      ...target.customClaims,
      role: "A",
      permissions: [...new Set(permissions)],
    });

    await writeAuditLog({
      actorUid: actor.uid,
      targetUid,
      action: "PERMISSION_GRANTED",
    });

    return { success: true };
  },
);
