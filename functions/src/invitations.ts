
import { randomBytes, createHash } from "node:crypto";
import {
  getFirestore,
  FieldValue,
  Timestamp,
} from "firebase-admin/firestore";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

import { requireSA } from "./security.js";
import { writeAuditLog } from "./audit.js";
import { enforceRateLimit } from "./rate-limit.js";

export const createInvitation = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const { role } = request.data ?? {};

    if (role !== "A" && role !== "Member") {
      throw new HttpsError(
        "invalid-argument",
        "Invalid invitation role.",
      );
    }

    await enforceRateLimit({
      key: `invite-create:${actor.uid}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
    });

    const token = randomBytes(32).toString("hex");

    const tokenHash = createHash("sha256")
      .update(token)
      .digest("hex");

    const expiresAt = Timestamp.fromMillis(
      Date.now() + 24 * 60 * 60 * 1000,
    );

    const db = getFirestore();

    await db.collection("invitations").doc(tokenHash).create({
      role,
      createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt,
      used: false,
    });

    await writeAuditLog({
      actorUid: actor.uid,
      action: "INVITATION_CREATED",
      details: { role },
    });

    return {
      invitationCode: token,
      expiresInHours: 24,
    };
  },
);
