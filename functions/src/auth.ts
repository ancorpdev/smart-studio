import { setCustomUserClaims } from "firebase-admin/auth";
import { onUserCreated } from "firebase-functions/v2/identity";

export const assignDefaultMemberRole = onUserCreated(
  async (event) => {
    const user = event.data;

    if (!user) {
      return;
    }

    // Every newly registered account starts as Member.
    // Only trusted backend code can later change this role.
    await setCustomUserClaims(user.uid, {
      role: "Member",
      permissions: [],
    });
  },
);
