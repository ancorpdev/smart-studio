import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";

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

import { requireAuthenticated, requireSA } from "./security.js";
import { writeAuditLog } from "./audit.js";
import { enforceRateLimit } from "./rate-limit.js";

const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;
const KEY_LENGTH = 64;

const RESET_COLLECTION = "passwordResetRequests";

function getString(data: unknown, key: string): string {
  if (typeof data !== "object" || data === null) {
    return "";
  }

  const value = (data as Record<string, unknown>)[key];

  return typeof value === "string" ? value : "";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function validatePassword(password: string): void {
  if (
    password.length < PASSWORD_MIN ||
    password.length > PASSWORD_MAX
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Password must be 10-128 characters.",
    );
  }
}

function derivePassword(
  password: string,
  salt: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      KEY_LENGTH,
      {
        N: 32768,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
      },
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(derivedKey);
      },
    );
  });
}

function isValidHex(value: string, length: number): boolean {
  return new RegExp(`^[a-f0-9]{${length}}$`).test(value);
}

// Member changes their own password using the old password.
export const changeMyPassword = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const user = await requireAuthenticated(request);

    const oldPassword = getString(
      request.data,
      "oldPassword",
    );

    const newPassword = getString(
      request.data,
      "newPassword",
    );

    validatePassword(newPassword);

    if (
      oldPassword.length < 1 ||
      oldPassword.length > PASSWORD_MAX
    ) {
      throw new HttpsError(
        "unauthenticated",
        "Old password is incorrect.",
      );
    }

    if (oldPassword === newPassword) {
      throw new HttpsError(
        "invalid-argument",
        "New password must be different.",
      );
    }

    await enforceRateLimit({
      key: `password-change:${user.uid}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
    });

    const db = getFirestore();
    const credentialRef = db
      .collection("userCredentials")
      .doc(user.uid);

    const snapshot = await credentialRef.get();

    if (!snapshot.exists) {
      throw new HttpsError(
        "failed-precondition",
        "Account credentials could not be verified.",
      );
    }

    const credential = snapshot.data()!;
    const oldSalt = credential.salt;
    const oldHash = credential.passwordHash;

    if (
      typeof oldSalt !== "string" ||
      typeof oldHash !== "string" ||
      !isValidHex(oldSalt, 32) ||
      !isValidHex(oldHash, KEY_LENGTH * 2) ||
      credential.algorithm !== "scrypt"
    ) {
      throw new HttpsError(
        "failed-precondition",
        "Account credentials need verification.",
      );
    }

    const calculatedHash = await derivePassword(
      oldPassword,
      oldSalt,
    );

    const expectedHash = Buffer.from(oldHash, "hex");

    if (!timingSafeEqual(calculatedHash, expectedHash)) {
      throw new HttpsError(
        "unauthenticated",
        "Old password is incorrect.",
      );
    }

    const newSalt = randomBytes(16).toString("hex");

    const newHash = (
      await derivePassword(newPassword, newSalt)
    ).toString("hex");

    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(credentialRef);

      if (
        !current.exists ||
        current.data()?.passwordHash !== oldHash ||
        current.data()?.salt !== oldSalt
      ) {
        throw new HttpsError(
          "aborted",
          "Password changed elsewhere. Please log in again.",
        );
      }

      transaction.update(credentialRef, {
        salt: newSalt,
        passwordHash: newHash,
        algorithm: "scrypt",
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    await getAuth().revokeRefreshTokens(user.uid);

    await writeAuditLog({
      actorUid: user.uid,
      targetUid: user.uid,
      action: "PASSWORD_CHANGED",
    });

    return {
      success: true,
      message: "Password changed. Please log in again.",
    };
  },
);

// Member requests a password reset.
// This endpoint does not reveal whether a username exists.
export const requestPasswordReset = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const ip = request.rawRequest.ip ?? "unknown";

    await enforceRateLimit({
      key: `password-reset-ip:${ip}`,
      maxAttempts: 10,
      windowMs: 60 * 60 * 1000,
    });

    const rawUsername = getString(
      request.data,
      "username",
    );

    const username = rawUsername.trim().toLowerCase();

    const genericResponse = {
      success: true,
      message:
        "If the account is eligible, a reset request has been submitted.",
    };

    if (
      username.length < 3 ||
      username.length > 24 ||
      !/^[a-z0-9._-]+$/.test(username)
    ) {
      return genericResponse;
    }

    const usernameHash = sha256(username);

    await enforceRateLimit({
      key: `password-reset-username:${usernameHash}`,
      maxAttempts: 1,
      windowMs: 24 * 60 * 60 * 1000,
    });

    const db = getFirestore();

    const usernameSnapshot = await db
      .collection("usernames")
      .doc(usernameHash)
      .get();

    if (!usernameSnapshot.exists) {
      return genericResponse;
    }

    const uid = usernameSnapshot.data()?.uid;

    if (typeof uid !== "string" || !uid) {
      return genericResponse;
    }

    let account;

    try {
      account = await getAuth().getUser(uid);
    } catch {
      return genericResponse;
    }

    // Only Member accounts can request this recovery process.
    if (
      account.disabled ||
      account.customClaims?.role !== "Member"
    ) {
      return genericResponse;
    }

    const existingRequest = await db
      .collection(RESET_COLLECTION)
      .where("uid", "==", uid)
      .where("status", "==", "pending")
      .limit(1)
      .get();

    if (!existingRequest.empty) {
      return genericResponse;
    }

    const requestRef = db
      .collection(RESET_COLLECTION)
      .doc();

    await requestRef.create({
      uid,
      username,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      requestedIpHash: sha256(ip),
    });

    await writeAuditLog({
      actorUid: "anonymous",
      targetUid: uid,
      action: "PASSWORD_RESET_REQUESTED",
      details: {
        usernameHash,
      },
    }).catch(() => undefined);

    return genericResponse;
  },
);

// SA views pending password reset requests.
export const listPasswordResetRequests = onCall(
  { enforceAppCheck: true },
  async (request) => {
    await requireSA(request);

    const snapshot = await getFirestore()
      .collection(RESET_COLLECTION)
      .where("status", "==", "pending")
      .orderBy("createdAt", "asc")
      .limit(50)
      .get();

    return {
      requests: snapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          requestId: doc.id,
          uid: data.uid,
          username: data.username,
          createdAt:
            data.createdAt instanceof Timestamp
              ? data.createdAt.toMillis()
              : null,
        };
      }),
    };
  },
);

// SA approves a request and sets a new password.
export const approvePasswordReset = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const requestId = getString(
      request.data,
      "requestId",
    );

    const newPassword = getString(
      request.data,
      "newPassword",
    );

    if (
      !/^[a-zA-Z0-9_-]{20,40}$/.test(requestId)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid reset request.",
      );
    }

    validatePassword(newPassword);

    await enforceRateLimit({
      key: `password-reset-approve:${actor.uid}`,
      maxAttempts: 20,
      windowMs: 60 * 60 * 1000,
    });

    const db = getFirestore();
    const auth = getAuth();

    const requestRef = db
      .collection(RESET_COLLECTION)
      .doc(requestId);

    const requestSnapshot = await requestRef.get();

    if (!requestSnapshot.exists) {
      throw new HttpsError(
        "not-found",
        "Reset request not found.",
      );
    }

    const requestData = requestSnapshot.data()!;
    const targetUid = requestData.uid;

    if (
      requestData.status !== "pending" ||
      typeof targetUid !== "string"
    ) {
      throw new HttpsError(
        "failed-precondition",
        "This request is no longer pending.",
      );
    }

    let targetAccount;

    try {
      targetAccount = await auth.getUser(targetUid);
    } catch {
      throw new HttpsError(
        "not-found",
        "Target account not found.",
      );
    }

    if (
      targetAccount.disabled ||
      targetAccount.customClaims?.role !== "Member"
    ) {
      throw new HttpsError(
        "permission-denied",
        "Only active Member accounts can be reset.",
      );
    }

    const salt = randomBytes(16).toString("hex");

    const passwordHash = (
      await derivePassword(newPassword, salt)
    ).toString("hex");

    const credentialRef = db
      .collection("userCredentials")
      .doc(targetUid);

    await db.runTransaction(async (transaction) => {
      const currentRequest = await transaction.get(requestRef);
      const credential = await transaction.get(credentialRef);

      if (
        !currentRequest.exists ||
        currentRequest.data()?.status !== "pending"
      ) {
        throw new HttpsError(
          "failed-precondition",
          "This request has already been processed.",
        );
      }

      if (!credential.exists) {
        throw new HttpsError(
          "failed-precondition",
          "Account credentials not found.",
        );
      }

      transaction.update(credentialRef, {
        salt,
        passwordHash,
        algorithm: "scrypt",
        updatedAt: FieldValue.serverTimestamp(),
      });

      transaction.update(requestRef, {
        status: "approved",
        processedBy: actor.uid,
        processedAt: FieldValue.serverTimestamp(),
      });
    });

    await auth.revokeRefreshTokens(targetUid);

    await writeAuditLog({
      actorUid: actor.uid,
      targetUid,
      action: "PASSWORD_RESET_APPROVED",
    });

    return {
      success: true,
      message: "Password reset successfully. User must log in again.",
    };
  },
);

// SA rejects a pending password reset request.
export const rejectPasswordReset = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const actor = await requireSA(request);

    const requestId = getString(
      request.data,
      "requestId",
    );

    if (
      !/^[a-zA-Z0-9_-]{20,40}$/.test(requestId)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid reset request.",
      );
    }

    const db = getFirestore();

    const requestRef = db
      .collection(RESET_COLLECTION)
      .doc(requestId);

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(requestRef);

      if (
        !snapshot.exists ||
        snapshot.data()?.status !== "pending"
      ) {
        throw new HttpsError(
          "failed-precondition",
          "Request not found or already processed.",
        );
      }

      transaction.update(requestRef, {
        status: "rejected",
        processedBy: actor.uid,
        processedAt: FieldValue.serverTimestamp(),
      });
    });

    const snapshot = await requestRef.get();
    const targetUid = snapshot.data()?.uid;

    await writeAuditLog({
      actorUid: actor.uid,
      targetUid:
        typeof targetUid === "string"
          ? targetUid
          : undefined,
      action: "PASSWORD_RESET_REJECTED",
    });

    return {
      success: true,
      message: "Password reset request rejected.",
    };
  },
);
