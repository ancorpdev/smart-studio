
import { getAuth } from "firebase-admin/auth";
import {
  getFirestore,
  FieldValue,
} from "firebase-admin/firestore";
import { timingSafeEqual } from "node:crypto";

function verifyBootstrapSecret(
  supplied: string,
): boolean {
  const expected = process.env.SA_BOOTSTRAP_SECRET;

  if (
    !expected ||
    expected.length < 32 ||
    supplied.length !== expected.length
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(supplied, "utf8"),
    Buffer.from(expected, "utf8"),
  );
}

/**
 * Trusted server-side use only.
 * Never expose this function as a public API.
 */
export async function bootstrapFirstSA(
  uid: string,
  setupSecret: string,
): Promise<void> {
  if (
    typeof uid !== "string" ||
    !uid.trim() ||
    typeof setupSecret !== "string" ||
    !verifyBootstrapSecret(setupSecret)
  ) {
    throw new Error("Invalid bootstrap credentials.");
  }

  const db = getFirestore();
  const auth = getAuth();

  const lockRef = db.doc(
    "systemSecurity/saBootstrap",
  );

  // Atomically reserve the one-time bootstrap.
  await db.runTransaction(async (transaction) => {
    const lock = await transaction.get(lockRef);

    if (lock.exists) {
      throw new Error(
        "SA bootstrap is already reserved or completed.",
      );
    }

    transaction.create(lockRef, {
      status: "reserved",
      createdAt: FieldValue.serverTimestamp(),
    });
  });

  try {
    const user = await auth.getUser(uid);

    if (user.disabled) {
      throw new Error("Target account is disabled.");
    }

    if (user.customClaims?.role === "SA") {
      throw new Error("Account is already an SA.");
    }

    await auth.setCustomUserClaims(uid, {
      ...user.customClaims,
      role: "SA",
      permissions: [],
    });

    await lockRef.update({
      status: "completed",
      completedAt: FieldValue.serverTimestamp(),
    });
  } catch (error) {
    await lockRef.update({
      status: "failed",
      failedAt: FieldValue.serverTimestamp(),
    });

    throw error;
  }
}
