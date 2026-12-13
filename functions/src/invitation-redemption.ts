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
      !/^[a-f0-9]{64}$/i.test(invitationCode)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid invitation code.",
      );
    }

    const tokenHash = createHash("sha256")
      .update(invitationCode)
      .digest("hex");

    const db = getFirestore();
    const auth = getAuth();

    const invitationRef = db
      .collection("invitations")
      .doc(tokenHash);

    const invitationRole = await db.runTransaction(
      async (transaction) => {
        const snapshot = await transaction.get(invitationRef);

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
        });

        return data.role as "A" | "Member";
      },
    );

    const user = await auth.getUser(uid);

    if (
      user.disabled ||
      user.customClaims?.role === "SA" ||
      user.customClaims?.role === "A"
    ) {
      throw new HttpsError(
        "permission-denied",
        "This account cannot redeem this invitation.",
      );
    }

    await auth.setCustomUserClaims(uid, {
      ...user.customClaims,
      role: invitationRole,
      permissions: [],
    });

    return {
      success: true,
      role: invitationRole,
    };
  },
);
