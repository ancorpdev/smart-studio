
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

function validateOperationId(operationId: string): void {
  if (
    typeof operationId !== "string" ||
    !operationId.trim() ||
    operationId.length > 128 ||
    operationId.includes("/")
  ) {
    throw new Error("Invalid security operation ID.");
  }
}

export async function createSecurityOperation(
  input: CreateSecurityOperationInput,
): Promise<string> {
  validateUid(input.actorUid);
  validateUid(input.targetUid);

  if (
    ![
      "ROLE_CHANGED",
      "PERMISSIONS_UPDATED",
      "ACCOUNT_BLOCKED",
      "ACCOUNT_UNBLOCKED",
    ].includes(input.action)
  ) {
    throw new Error("Invalid security operation action.");
  }

  const operationRef = getFirestore()
    .collection(COLLECTION)
    .doc();

  await operationRef.create({
    actorUid: input.actorUid,
    targetUid: input.targetUid,
    action: input.action,
    details: input.details ?? {},
    status: "in_progress",
    stage: "started",
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  return operationRef.id;
}

export async function updateSecurityOperation(
  operationId: string,
  stage: SecurityOperationStage,
): Promise<void> {
  validateOperationId(operationId);

  const validStages: SecurityOperationStage[] = [
    "claims_updated",
    "account_updated",
    "tokens_revoked",
    "audit_written",
  ];

  if (!validStages.includes(stage)) {
    throw new Error("Invalid security operation stage.");
  }

  const operationRef = getFirestore()
    .collection(COLLECTION)
    .doc(operationId);

  await getFirestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(operationRef);

    if (!snapshot.exists) {
      throw new Error("Security operation not found.");
    }

    const data = snapshot.data();

    if (data?.status !== "in_progress") {
      throw new Error("Security operation is not in progress.");
    }

    const currentStage = data?.stage;

    const allowedTransitions: Record<
      string,
      SecurityOperationStage[]
    > = {
      started: ["claims_updated", "account_updated"],
      claims_updated: ["tokens_revoked"],
      account_updated: ["tokens_revoked"],
      tokens_revoked: ["audit_written"],
    };

    if (
      typeof currentStage !== "string" ||
      !allowedTransitions[currentStage]?.includes(stage)
    ) {
      throw new Error("Invalid security operation stage transition.");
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
  validateOperationId(operationId);

  const operationRef = getFirestore()
    .collection(COLLECTION)
    .doc(operationId);

  await getFirestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(operationRef);

    if (!snapshot.exists) {
      throw new Error("Security operation not found.");
    }

    const data = snapshot.data();

    if (
      data?.status !== "in_progress" ||
      data?.stage !== "audit_written"
    ) {
      throw new Error(
        "Operation cannot complete before audit is written.",
      );
    }

    transaction.update(operationRef, {
      status: "completed",
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export async function markSecurityOperationForReview(
  operationId: string,
  errorCode: string,
): Promise<void> {
  validateOperationId(operationId);

  if (
    typeof errorCode !== "string" ||
    !/^[A-Z0-9_]{1,64}$/.test(errorCode)
  ) {
    throw new Error("Invalid security operation error code.");
  }

  const operationRef = getFirestore()
    .collection(COLLECTION)
    .doc(operationId);

  await getFirestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(operationRef);

    if (!snapshot.exists) {
      throw new Error("Security operation not found.");
    }

    if (snapshot.data()?.status !== "in_progress") {
      throw new Error("Security operation is not in progress.");
    }

    transaction.update(operationRef, {
      status: "needs_review",
      errorCode,
      failedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}
