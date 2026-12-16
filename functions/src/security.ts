import { getAuth } from "firebase-admin/auth";
import {
  CallableRequest,
  HttpsError,
} from "firebase-functions/v2/https";

export type UserRole = "SA" | "A" | "Member";

export type AdminPermission =
  | "upload_materials"
  | "manage_quizzes"
  | "manage_announcements"
  | "manage_upcoming_cards"
  | "moderate_community";

export interface VerifiedUser {
  uid: string;
  role: UserRole;
  permissions: AdminPermission[];
}

const ALLOWED_PERMISSIONS: AdminPermission[] = [
  "upload_materials",
  "manage_quizzes",
  "manage_announcements",
  "manage_upcoming_cards",
  "moderate_community",
];

export async function requireAuthenticated(
  request: CallableRequest<unknown>,
): Promise<VerifiedUser> {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "Login required.",
    );
  }

  const uid = request.auth.uid;

  let account;

  try {
    account = await getAuth().getUser(uid);
  } catch {
    throw new HttpsError(
      "unauthenticated",
      "Account verification failed.",
    );
  }

  if (account.disabled) {
    throw new HttpsError(
      "permission-denied",
      "This account is disabled.",
    );
  }

  const authTime = request.auth.token.auth_time;
  const validAfter = account.tokensValidAfterTime
    ? Math.floor(
        new Date(account.tokensValidAfterTime).getTime() / 1000,
      )
    : 0;

  if (
    typeof authTime !== "number" ||
    authTime < validAfter
  ) {
    throw new HttpsError(
      "unauthenticated",
      "Session revoked. Please log in again.",
    );
  }

  const role = account.customClaims?.role;

  if (
    role !== "SA" &&
    role !== "A" &&
    role !== "Member"
  ) {
    throw new HttpsError(
      "permission-denied",
      "Verified role required.",
    );
  }

  const rawPermissions = account.customClaims?.permissions;

  const permissions =
    role === "A" && Array.isArray(rawPermissions)
      ? rawPermissions.filter(
          (item): item is AdminPermission =>
            typeof item === "string" &&
            ALLOWED_PERMISSIONS.includes(
              item as AdminPermission,
            ),
        )
      : [];

  return {
    uid,
    role,
    permissions,
  };
}

export async function requireSA(
  request: CallableRequest<unknown>,
): Promise<VerifiedUser> {
  const user = await requireAuthenticated(request);

  if (user.role !== "SA") {
    throw new HttpsError(
      "permission-denied",
      "Super Admin access required.",
    );
  }

  return user;
}

export async function requirePermission(
  request: CallableRequest<unknown>,
  permission: AdminPermission,
): Promise<VerifiedUser> {
  const user = await requireAuthenticated(request);

  if (
    user.role !== "SA" &&
    !user.permissions.includes(permission)
  ) {
    throw new HttpsError(
      "permission-denied",
      "You do not have this permission.",
    );
  }

  return user;
}
