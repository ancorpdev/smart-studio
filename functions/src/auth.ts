
import { getAuth } from "firebase-admin/auth";
import { auth } from "firebase-functions/v1";

export const assignDefaultMemberRole = auth
  .user()
  .onCreate(async (user) => {
    await getAuth().setCustomUserClaims(user.uid, {
      role: "Member",
      permissions: [],
    });
  });
