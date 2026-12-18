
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

import { enforceRateLimit } from "./rate-limit.js";
import { writeAuditLog } from "./audit.js";

const USERNAME_MIN = 3;
const USERNAME_MAX = 24;
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;
const KEY_LENGTH = 64;

type InvitationRole = "Member" | "A";

function getString(data: unknown, key: string): string {
  if (typeof data !== "object" || data === null) {
    return "";
  }

  const value = (data as Record<string, unknown>)[key];

  return typeof value === "string" ? value : "";
}

function normalizeUsername(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpsError("invalid-argument", "Invalid username.");
  }

  const username = value.trim().toLowerCase();

  if (
    username.length < USERNAME_MIN ||
    username.length > USERNAME_MAX ||
    !/^[a-z0-9._-]+$/.test(username)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Username must be 3-24 characters.",
    );
  }

  return username;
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

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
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

function validHex(value: string, length: number): boolean {
  return new RegExp(`^[a-f0-9]{${length}}$`).test(value);
}

// Register a Member or Admin using an SA-issued invitation.
export const registerWithUsername = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const username = normalizeUsername(
      getString(request.data, "username"),
    );

    const password = getString(request.data, "password");
    const invitationCode = getString(
      request.data,
      "invitationCode",
    );

    validatePassword(password);

    if (!validHex(invitationCode, 64)) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid invitation code.",
      );
    }

    const ip = request.rawRequest.ip ?? "unknown";
    const usernameId = sha256(username);
    const registrationId = randomBytes(32).toString("hex");

    await enforceRateLimit({
      key: `register-ip:${ip}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
    });

    await enforceRateLimit({
      key: `register-username:${usernameId}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
    });

    const salt = randomBytes(16).toString("hex");

    const passwordHash = (
      await derivePassword(password, salt)
    ).toString("hex");

    const db = getFirestore();
    const auth = getAuth();

    const usernameRef = db
      .collection("usernames")
      .doc(usernameId);

    const invitationRef = db
      .collection("invitations")
      .doc(sha256(invitationCode));

    // Reserve username and invitation atomically.
    const invitationRole = await db.runTransaction(
      async (transaction): Promise<InvitationRole> => {
        const usernameSnapshot =
          await transaction.get(usernameRef);

        const invitationSnapshot =
          await transaction.get(invitationRef);

        if (usernameSnapshot.exists) {
          const existing = usernameSnapshot.data() ?? {};
          const expiry = existing.expiresAt;

          const activeReservation =
            expiry instanceof Timestamp &&
            expiry.toMillis() > Date.now();

          if (
            typeof existing.uid === "string" ||
            activeReservation
          ) {
            throw new HttpsError(
              "already-exists",
              "This username is unavailable.",
            );
          }
        }

        if (!invitationSnapshot.exists) {
          throw new HttpsError(
            "failed-precondition",
            "Invitation is invalid or unavailable.",
          );
        }

        const invitation = invitationSnapshot.data()!;

        if (
          invitation.used !== false ||
          (invitation.role !== "Member" &&
            invitation.role !== "A") ||
          !(invitation.expiresAt instanceof Timestamp) ||
          invitation.expiresAt.toMillis() <= Date.now()
        ) {
          throw new HttpsError(
            "failed-precondition",
            "Invitation is expired or unavailable.",
          );
        }

        transaction.set(usernameRef, {
          username,
          registrationId,
          expiresAt: Timestamp.fromMillis(
            Date.now() + 15 * 60 * 1000,
          ),
          reservedAt: FieldValue.serverTimestamp(),
        });

        transaction.update(invitationRef, {
          used: true,
          registrationId,
          redemptionState: "pending",
        });

        return invitation.role as InvitationRole;
      },
    );

    let uid: string | undefined;
    let registrationCommitted = false;

    try {
      const user = await auth.createUser({
        displayName: username,
        disabled: false,
      });

      uid = user.uid;

      // Apply the role authorized by the SA invitation.
      await auth.setCustomUserClaims(uid, {
        role: invitationRole,
        permissions: [],
      });

      await db.runTransaction(async (transaction) => {
        const reservation =
          await transaction.get(usernameRef);

        const invitation =
          await transaction.get(invitationRef);

        if (
          !reservation.exists ||
          reservation.data()?.registrationId !== registrationId ||
          !invitation.exists ||
          invitation.data()?.registrationId !== registrationId ||
          invitation.data()?.role !== invitationRole
        ) {
          throw new Error("Registration reservation lost.");
        }

        transaction.set(usernameRef, {
          username,
          uid,
          registeredAt: FieldValue.serverTimestamp(),
        });

        transaction.create(
          db.collection("userCredentials").doc(uid!),
          {
            salt,
            passwordHash,
            algorithm: "scrypt",
            createdAt: FieldValue.serverTimestamp(),
          },
        );

        transaction.update(invitationRef, {
          redemptionState: "completed",
          usedBy: uid,
          completedAt: FieldValue.serverTimestamp(),
          registrationId: FieldValue.delete(),
        });
      });

      // Registration is now permanently committed.
      registrationCommitted = true;

      await writeAuditLog({
        actorUid: uid,
        targetUid: uid,
        action: "USERNAME_REGISTERED",
        details: {
          username,
          role: invitationRole,
        },
      }).catch(() => undefined);

      const customToken = await auth.createCustomToken(uid);

      return {
        success: true,
        uid,
        customToken,
        role: invitationRole,
      };
    } catch (error) {
      // Never delete an account after registration is committed.
      if (!registrationCommitted) {
        if (uid) {
          await auth.deleteUser(uid).catch(() => undefined);
        }

        await db.runTransaction(async (transaction) => {
          const reservation =
            await transaction.get(usernameRef);

          const invitation =
            await transaction.get(invitationRef);

          if (
            reservation.exists &&
            reservation.data()?.registrationId === registrationId
          ) {
            transaction.delete(usernameRef);
          }

          if (
            invitation.exists &&
            invitation.data()?.registrationId === registrationId
          ) {
            transaction.update(invitationRef, {
              used: false,
              redemptionState: FieldValue.delete(),
              registrationId: FieldValue.delete(),
            });
          }
        }).catch(() => undefined);
      }

      console.error("Username registration failed:", error);

      throw new HttpsError(
        "internal",
        registrationCommitted
          ? "Account created. Please try logging in."
          : "Registration could not be completed. Please try again.",
      );
    }
  },
);

// Login using username and password.
export const loginWithUsername = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const username = normalizeUsername(
      getString(request.data, "username"),
    );

    const password = getString(request.data, "password");

    if (
      password.length < 1 ||
      password.length > PASSWORD_MAX
    ) {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    const ip = request.rawRequest.ip ?? "unknown";
    const usernameId = sha256(username);

    await enforceRateLimit({
      key: `login-ip:${ip}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
    });

    await enforceRateLimit({
      key: `login-username:${usernameId}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
    });

    const db = getFirestore();
    const auth = getAuth();

    const usernameSnapshot = await db
      .collection("usernames")
      .doc(usernameId)
      .get();

    if (!usernameSnapshot.exists) {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    const uid = usernameSnapshot.data()?.uid;

    if (typeof uid !== "string" || !uid) {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    const credentialSnapshot = await db
      .collection("userCredentials")
      .doc(uid)
      .get();

    if (!credentialSnapshot.exists) {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    const credential = credentialSnapshot.data()!;
    const salt = credential.salt;
    const storedHash = credential.passwordHash;

    if (
      typeof salt !== "string" ||
      typeof storedHash !== "string" ||
      !validHex(salt, 32) ||
      !validHex(storedHash, KEY_LENGTH * 2) ||
      credential.algorithm !== "scrypt"
    ) {
      throw new HttpsError(
        "internal",
        "Account credentials need verification.",
      );
    }

    const calculatedHash = await derivePassword(password, salt);
    const expectedHash = Buffer.from(storedHash, "hex");

    if (!timingSafeEqual(calculatedHash, expectedHash)) {
      await writeAuditLog({
        actorUid: "anonymous",
        action: "USERNAME_LOGIN_FAILED",
        details: { usernameHash: usernameId },
      }).catch(() => undefined);

      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    let account;

    try {
      account = await auth.getUser(uid);
    } catch {
      throw new HttpsError(
        "unauthenticated",
        "Invalid username or password.",
      );
    }

    if (account.disabled) {
      throw new HttpsError(
        "permission-denied",
        "This account is disabled.",
      );
    }

    const role = account.customClaims?.role;

    if (
      role !== "Member" &&
      role !== "A" &&
      role !== "SA"
    ) {
      throw new HttpsError(
        "permission-denied",
        "Account role verification failed.",
      );
    }

    const customToken = await auth.createCustomToken(uid);

    await writeAuditLog({
      actorUid: uid,
      targetUid: uid,
      action: "USERNAME_LOGIN_SUCCESS",
    }).catch(() => undefined);

    return {
      success: true,
      customToken,
      role,
    };
  },
);
