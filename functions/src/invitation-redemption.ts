
import { createHash } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import {
  getFirestore,
  FieldValue,
  Timestamp,
} from "firebase-admin/firestore";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

import { enforceRateLimit } from "./rate-limit.js";
import { writeAuditLog } from "./audit.js";

export const redeemInvitation = onCall(
  { enforceAppCheck: true },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError(
        "unauthenticated",
        "Please log in first.",
      );
    }

    const uid = request.auth.uid;

    await enforceRateLimit({
      key: `invite-redeem:${uid}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
    });

    const { invitationCode } = request.data ?? {};

    if (
      typeof invitationCode !== "string" ||
      !/^[a-f0-9]{64}$/.test(invitationCode)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid invitation code.",
      );
    }

    const auth = getAuth();
    const db = getFirestore();

    const user = await auth.getUser(uid);

    if (user.disabled) {
      throw new HttpsError(
        "permission-denied",
        "Disabled accounts cannot redeem invitations.",
      );
    }

    const authTime = request.auth.token.auth_time;

    const tokensValidAfterTime = user.tokensValidAfterTime
      ? Math.floor(
          new Date(user.tokensValidAfterTime).getTime() / 1000,
        )
      : 0;

    if (
      typeof authTime !== "number" ||
      !Number.isFinite(tokensValidAfterTime) ||
      authTime < tokensValidAfterTime
    ) {
      throw new HttpsError(
        "unauthenticated",
        "Your session has expired. Please log in again.",
      );
    }

    const currentRole = user.customClaims?.role;

    if (
      currentRole !== undefined &&
      currentRole !== "Member"
    ) {
      throw new HttpsError(
        "permission-denied",
        "This account cannot redeem an invitation.",
      );
    }

    const tokenHash = createHash("sha256")
      .update(invitationCode)
      .digest("hex");

    const invitationRef = db
      .collection("invitations")
      .doc(tokenHash);

    const invitationRole = await db.runTransaction(
      async (transaction) => {
        const snapshot = await transaction.get(
          invitationRef,
        );

        if (!snapshot.exists) {
          throw new HttpsError(
            "not-found",
            "Invitation is invalid or already used.",
          );
        }

        const data = snapshot.data()!;

        if (
          data.used === true ||
          !(data.expiresAt instanceof Timestamp) ||
          data.expiresAt.toMillis() <= Date.now() ||
          (data.role !== "A" && data.role !== "Member")
        ) {
          throw new HttpsError(
            "failed-precondition",
            "Invitation is expired or unavailable.",
          );
        }

        transaction.update(invitationRef, {
          used: true,
          usedBy: uid,
          usedAt: FieldValue.serverTimestamp(),
          redemptionState: "pending",
        });

        return data.role as "A" | "Member";
      },
    );

    // Step 1: Apply the invited role.
    try {
      await auth.setCustomUserClaims(uid, {
        ...user.customClaims,
        role: invitationRole,
        permissions: [],
      });
    } catch {
      await invitationRef.update({
        redemptionState: "failed",
        failedAt: FieldValue.serverTimestamp(),
      }).catch(() => undefined);

      throw new HttpsError(
        "internal",
        "Unable to apply invitation role. Contact support.",
      );
    }

    // Step 2: Mark claims as applied.
    try {
      await invitationRef.update({
        redemptionState: "claims_applied",
        claimsAppliedAt: FieldValue.serverTimestamp(),
      });
    } catch {
      // Keep the existing pending state.
      // Role claims may already have been applied.
      throw new HttpsError(
        "internal",
        "Role was applied, but invitation status needs review.",
      );
    }

    // Step 3: Write the audit record.
    try {
      await writeAuditLog({
        actorUid: uid,
        targetUid: uid,
        action: "INVITATION_REDEEMED",
        details: {
          role: invitationRole,
        },
      });
    } catch {
      // Do not mark redemption as failed here.
      // The role claims have already been applied.
      throw new HttpsError(
        "internal",
        "Role was applied, but audit logging needs review.",
      );
    }

    // Step 4: Mark redemption completed.
    try {
      await invitationRef.update({
        redemptionState: "completed",
        completedAt: FieldValue.serverTimestamp(),
      });
    } catch {
      // Keep claims_applied so the status is not misreported.
      throw new HttpsError(
        "internal",
        "Role was applied, but completion status needs review.",
      );
    }

    return {
      success: true,
      role: invitationRole,
      refreshTokenRequired: true,
    };
  },
);
