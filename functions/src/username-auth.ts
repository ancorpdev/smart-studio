import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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

const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 24;
const RESERVATION_MINUTES = 15;

function normalizeUsername(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpsError(
      "invalid-argument",
      "A valid username is required.",
    );
  }

  const username = value.trim().toLowerCase();

  if (
    username.length < USERNAME_MIN_LENGTH ||
    username.length > USERNAME_MAX_LENGTH ||
    !/^[a-z0-9._-]+$/.test(username)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Username must be 3-24 characters and use only letters, numbers, dots, underscores or hyphens.",
    );
  }

  return username;
}

function usernameHash(username: string): string {
  return createHash("sha256")
    .update(username)
    .digest("hex");
}

function internalAuthEmail(username: string): string {
  return `u-${usernameHash(username)}@users.smartstudio.invalid`;
}

function hashToken(token: string): string {
  return createHash("sha256")
    .update(token)
    .digest("hex");
}

function safeHashCompare(
  first: string,
  second: string,
): boolean {
  if (
    !/^[a-f0-9]{64}$/.test(first) ||
    !/^[a-f0-9]{64}$/.test(second)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(first, "hex"),
    Buffer.from(second, "hex"),
  );
}

function getString(
  data: unknown,
  key: string,
): string {
  if (
    typeof data !== "object" ||
    data === null ||
    !(key in data)
  ) {
    return "";
  }

  const value = (data as Record<string, unknown>)[key];

  return typeof value === "string" ? value : "";
}

// Step 1: Reserve a username before creating the Auth account.
export const reserveUsername = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const username = normalizeUsername(
      getString(request.data, "username"),
    );

    const ip = request.rawRequest.ip ?? "unknown";

    await enforceRateLimit({
      key: `username-reserve-ip:${ip}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
    });

    const db = getFirestore();
    const usernameId = usernameHash(username);
    const usernameRef = db
      .collection("usernames")
      .doc(usernameId);

    const registrationToken = randomBytes(32).toString("hex");
    const registrationTokenHash = hashToken(registrationToken);

    const expiresAt = Timestamp.fromMillis(
      Date.now() + RESERVATION_MINUTES * 60 * 1000,
    );

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(usernameRef);

      if (snapshot.exists) {
        const existing = snapshot.data() ?? {};

        if (typeof existing.uid === "string" && existing.uid) {
          throw new HttpsError(
            "already-exists",
            "This username is already taken.",
          );
        }

        const oldExpiry = existing.expiresAt;

        if (
          oldExpiry instanceof Timestamp &&
          oldExpiry.toMillis() > Date.now()
        ) {
          throw new HttpsError(
            "already-exists",
            "This username is temporarily reserved. Try another username.",
          );
        }
      }

      transaction.set(usernameRef, {
        username,
        registrationTokenHash,
        expiresAt,
        reservedAt: FieldValue.serverTimestamp(),
      });
    });

    return {
      registrationToken,
      authEmail: internalAuthEmail(username),
      expiresInMinutes: RESERVATION_MINUTES,
    };
  },
);

// Step 2: Finalize the username after Firebase Auth account creation.
export const finalizeUsernameRegistration = onCall(
  { enforceAppCheck: true },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError(
        "unauthenticated",
        "Authentication is required.",
      );
    }

    const username = normalizeUsername(
      getString(request.data, "username"),
    );

    const registrationToken = getString(
      request.data,
      "registrationToken",
    );

    if (!/^[a-f0-9]{64}$/.test(registrationToken)) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid registration token.",
      );
    }

    const uid = request.auth.uid;
    const expectedEmail = internalAuthEmail(username);

    let account;

    try {
      account = await getAuth().getUser(uid);
    } catch {
      throw new HttpsError(
        "unauthenticated",
        "Account verification failed.",
      );
    }

    if (
      account.disabled ||
      account.email !== expectedEmail
    ) {
      throw new HttpsError(
        "permission-denied",
        "Account does not match the reserved username.",
      );
    }

    const db = getFirestore();
    const usernameRef = db
      .collection("usernames")
      .doc(usernameHash(username));

    const suppliedTokenHash = hashToken(registrationToken);

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(usernameRef);

      if (!snapshot.exists) {
        throw new HttpsError(
          "failed-precondition",
          "Username reservation not found.",
        );
      }

      const existing = snapshot.data() ?? {};
      const expiresAt = existing.expiresAt;

      if (
        typeof existing.registrationTokenHash !== "string" ||
        !safeHashCompare(
          existing.registrationTokenHash,
          suppliedTokenHash,
        ) ||
        !(expiresAt instanceof Timestamp) ||
        expiresAt.toMillis() <= Date.now()
      ) {
        throw new HttpsError(
          "failed-precondition",
          "Username reservation is invalid or expired.",
        );
      }

      if (typeof existing.uid === "string" && existing.uid) {
        throw new HttpsError(
          "already-exists",
          "This username is already registered.",
        );
      }

      transaction.update(usernameRef, {
        uid,
        authEmail: expectedEmail,
        registeredAt: FieldValue.serverTimestamp(),
        registrationTokenHash: FieldValue.delete(),
        expiresAt: FieldValue.delete(),
      });
    });

    return {
      success: true,
      username,
    };
  },
);

// Step 3: Resolve username to the internal Firebase Auth email for login.
export const resolveUsernameForLogin = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const username = normalizeUsername(
      getString(request.data, "username"),
    );

    const ip = request.rawRequest.ip ?? "unknown";
    const usernameId = usernameHash(username);

    await enforceRateLimit({
      key: `username-login-ip:${ip}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
    });

    await enforceRateLimit({
      key: `username-login:${usernameId}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
    });

    const db = getFirestore();
    const snapshot = await db
      .collection("usernames")
      .doc(usernameId)
      .get();

    if (!snapshot.exists) {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    const data = snapshot.data() ?? {};
    const uid = data.uid;

    if (typeof uid !== "string" || !uid) {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    try {
      const account = await getAuth().getUser(uid);

      if (
        account.disabled ||
        account.email !== internalAuthEmail(username)
      ) {
        throw new Error("Account unavailable.");
      }
    } catch {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    return {
      authEmail: internalAuthEmail(username),
    };
  },
);
