
import { getFirestore, FieldValue } from "firebase-admin/firestore";

export type AuditAction =
  | "ROLE_CHANGED"
  | "PERMISSION_GRANTED"
  | "PERMISSION_REVOKED"
  | "ACCOUNT_BLOCKED"
  | "ACCOUNT_UNBLOCKED"
  | "INVITATION_CREATED"
  | "INVITATION_REDEEMED"
  | "SECURITY_ACCESS_DENIED";

interface AuditEntry {
  actorUid: string;
  action: AuditAction;
  targetUid?: string;
  details?: Record<string, string | boolean | number>;
}

export async function writeAuditLog(
  entry: AuditEntry,
): Promise<void> {
  if (!entry.actorUid || !entry.action) {
    throw new Error("Invalid audit entry.");
  }

  await getFirestore()
    .collection("securityAuditLogs")
    .add({
      actorUid: entry.actorUid,
      action: entry.action,
      targetUid: entry.targetUid ?? null,
      details: entry.details ?? {},
      createdAt: FieldValue.serverTimestamp(),
    });
}
