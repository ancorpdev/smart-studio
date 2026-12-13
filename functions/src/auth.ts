
import { setCustomUserClaims } from "firebase-admin/auth";
import { auth } from "firebase-functions/v1";

export const assignDefaultMemberRole = auth
  .user()
  .onCreate(async (user) => {
    await setCustomUserClaims(user.uid, {
      role: "Member",
      permissions: [],
    });
  });
