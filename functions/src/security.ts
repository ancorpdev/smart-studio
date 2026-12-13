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

export function requireAuthenticated(
  request: CallableRequest<unknown>,
): VerifiedUser {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "Login required.",
    );
  }

  const token = request.auth.token;
  const role = token.role;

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

  const permissions =
    role === "A" && Array.isArray(token.permissions)
      ? token.permissions.filter(
          (item): item is AdminPermission =>
            typeof item === "string" &&
            [
              "upload_materials",
              "manage_quizzes",
              "manage_announcements",
              "manage_upcoming_cards",
              "moderate_community",
            ].includes(item),
        )
      : [];

  return {
    uid: request.auth.uid,
    role,
    permissions,
  };
}

export function requireSA(
  request: CallableRequest<unknown>,
): VerifiedUser {
  const user = requireAuthenticated(request);

  if (user.role !== "SA") {
    throw new HttpsError(
      "permission-denied",
      "Super Admin access required.",
    );
  }

  return user;
}

export function requirePermission(
  request: CallableRequest<unknown>,
  permission: AdminPermission,
): VerifiedUser {
  const user = requireAuthenticated(request);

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
