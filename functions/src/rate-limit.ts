import {
  getFirestore,
  Timestamp,
} from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";

interface RateLimitOptions {
  key: string;
  maxAttempts: number;
  windowMs: number;
}

export async function enforceRateLimit(
  options: RateLimitOptions,
): Promise<void> {
  const { key, maxAttempts, windowMs } = options;

  if (
    !key ||
    key.length > 200 ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    !Number.isInteger(windowMs) ||
    windowMs < 1000
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Invalid rate limit configuration.",
    );
  }

  const db = getFirestore();

  const safeKey = Buffer.from(key).toString("base64url");

  const ref = db
    .collection("securityRateLimits")
    .doc(safeKey);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const now = Date.now();

    const data = snapshot.data();

    const resetAt =
      data?.resetAt instanceof Timestamp
        ? data.resetAt.toMillis()
        : 0;

    let attempts =
      typeof data?.attempts === "number"
        ? data.attempts
        : 0;

    if (!snapshot.exists || resetAt <= now) {
      attempts = 0;
    }

    if (attempts >= maxAttempts) {
      throw new HttpsError(
        "resource-exhausted",
        "Too many requests. Please try again later.",
      );
    }

    transaction.set(ref, {
      attempts: attempts + 1,
      resetAt: Timestamp.fromMillis(
        resetAt > now ? resetAt : now + windowMs,
      ),
    });
  });
}
