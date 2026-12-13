import { HttpsError } from "firebase-functions/v2/https";

/**
 * Reject requests that do not contain a verified
 * Firebase App Check token.
 *
 * Use enforceAppCheck: true on sensitive callable
 * functions as the primary enforcement mechanism.
 */
export function requireAppCheck(
  app: { appId?: string } | undefined,
): void {
  if (!app?.appId) {
    throw new HttpsError(
      "failed-precondition",
      "App verification required.",
    );
  }
}

