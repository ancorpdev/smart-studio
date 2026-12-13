import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import {
  onCall,
  HttpsError,
} from "firebase-functions/v2/https";

/**
 * SA bootstrap is intentionally NOT a public callable function.
 *
 * Create the first SA only through a trusted,
 * one-time server-side administrative process.
 */

export async function bootstrapFirstSA(
  uid: string,
  setupSecret: string,
): Promise<void> {
  if (
    !uid ||
    !setupSecret ||
    setupSecret.length < 32
  ) {
    throw new Error("Invalid bootstrap configuration.");
  }

  const db = getFirestore();
  const auth = getAuth();

  const lockRef = db.doc("systemSecurity/saBootstrap");

  await db.runTransaction(async (transaction) => {
    const lock = await transaction.get(lockRef);

    if (lock.exists && lock.get("completed") === true) {
      throw new Error("SA bootstrap has already been completed.");
    }

    const user = await auth.getUser(uid);

    await auth.setCustomUserClaims(uid, {
      ...user.customClaims,
      role: "SA",
      permissions: [],
    });

    transaction.set(lockRef, {
      completed: true,
      completedAt: FieldValue.serverTimestamp(),
      createdBy: "trusted-server-bootstrap",
    });
  });
}
