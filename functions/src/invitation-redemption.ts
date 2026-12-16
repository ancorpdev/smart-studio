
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

    try {
      await auth.setCustomUserClaims(uid, {
        ...user.customClaims,
        role: invitationRole,
        permissions: [],
      });

      await invitationRef.update({
        redemptionState: "completed",
        completedAt: FieldValue.serverTimestamp(),
      });

      await writeAuditLog({
        actorUid: uid,
        targetUid: uid,
        action: "INVITATION_REDEEMED",
        details: {
          role: invitationRole,
        },
      });
    } catch (error) {
      await invitationRef.update({
        redemptionState: "failed",
        failedAt: FieldValue.serverTimestamp(),
      }).catch(() => undefined);

      throw new HttpsError(
        "internal",
        "Invitation processing failed. Contact support.",
      );
    }

    return {
      success: true,
      role: invitationRole,
      refreshTokenRequired: true,
    };
  },
);
