/**
 * Default Member role trigger intentionally removed.
 *
 * All supported account creation flows assign roles explicitly:
 * - Username registration: role comes from an SA-issued invitation.
 * - First SA setup: role is assigned by bootstrapFirstSA.
 *
 * Do not add an unconditional Member role trigger here.
 * It could overwrite an Admin role assigned during registration.
 */
