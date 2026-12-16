
import {
  FieldValue,
  getFirestore,
} from "firebase-admin/firestore";

export type SecurityOperationAction =
  | "ROLE_CHANGED"
  | "PERMISSIONS_UPDATED"
  | "ACCOUNT_BLOCKED"
  | "ACCOUNT_UNBLOCKED";

export type SecurityOperationStage =
  | "started"
  | "claims_updated"
  | "account_updated"
  | "tokens_revoked"
  | "audit_written";

export type SecurityOperationStatus =
  | "in_progress"
  | "completed"
  | "needs_review";

interface CreateSecurityOperationInput {
  actorUid: string;
  targetUid: string;
  action: SecurityOperationAction;
  details?: Record<string, string | boolean | number>;
}

const COLLECTION = "securityOperations";

function validateUid(uid: string): void {
  if (
    typeof uid !== "string" ||
    !uid.trim() ||
    uid.length > 128
  ) {
    throw new Error("Invalid security operation UID.");
  }
}

export async function createSecurityOperation(
  input: CreateSecurityOperationInput,
): Promise<string> {
  validateUid(input.actorUid);
  validateUid(input.targetUid);

  if (!input.action) {
    throw new Error("Invalid security operation action.");
  }

  const db = getFirestore();

  const operationRef = db.collection(COLLECTION).doc();

  await operationRef.create({
    actorUid: input.actorUid,
    targetUid: input.targetUid,
    action: input.action,
    details: input.details ?? {},
    status: "in_progress" as SecurityOperationStatus,
    stage: "started" as SecurityOperationStage,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  return operationRef.id;
}

export async function updateSecurityOperation(
  operationId: string,
  stage: SecurityOperationStage,
): Promise<void> {
  if (!operationId || !stage) {
    throw new Error("Invalid security operation update.");
  }

  const db = getFirestore();
  const operationRef = db.collection(COLLECTION).doc(operationId);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(operationRef);

    if (!snapshot.exists) {
      throw new Error("Security operation not found.");
    }

    if (snapshot.data()?.status !== "in_progress") {
      throw new Error("Security operation is not in progress.");
    }

    transaction.update(operationRef, {
      stage,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export async function completeSecurityOperation(
  operationId: string,
): Promise<void> {
  if (!operationId) {
    throw new Error("Invalid security operation ID.");
  }

  const db = getFirestore();
  const operationRef = db.collection(COLLECTION).doc(operationId);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(operationRef);

    if (!snapshot.exists) {
      throw new Error("Security operation not found.");
    }

    if (snapshot.data()?.status !== "in_progress") {
      throw new Error("Security operation is not in progress.");
    }

    transaction.update(operationRef, {
      status: "completed" as SecurityOperationStatus,
      stage: "audit_written" as SecurityOperationStage,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export async function markSecurityOperationForReview(
  operationId: string,
  errorCode: string,
): Promise<void> {
  if (
    !operationId ||
    typeof errorCode !== "string" ||
    !/^[A-Z0-9_]{1,64}$/.test(errorCode)
  ) {
    throw new Error("Invalid security operation failure details.");
  }

  const db = getFirestore();
  const operationRef = db.collection(COLLECTION).doc(operationId);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(operationRef);

    if (!snapshot.exists) {
      throw new Error("Security operation not found.");
    }

    if (snapshot.data()?.status !== "in_progress") {
      throw new Error("Security operation is not in progress.");
    }

    transaction.update(operationRef, {
      status: "needs_review" as SecurityOperationStatus,
      errorCode,
      failedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  }
