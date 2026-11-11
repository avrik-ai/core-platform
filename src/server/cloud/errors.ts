/** Feature 006's errors (contracts/server-cloud.md, "Errors"). */
import "server-only";

/** Why a connection couldn't be completed (contracts/server-cloud.md, "Errors"). */
export type CloudConnectErrorCode =
  | "malformed_role"
  | "refused"
  | "wrong_account"
  | "confirm_account"
  | "already_connected"
  | "unreachable";

export class CloudConnectionError extends Error {
  constructor(
    readonly code: CloudConnectErrorCode,
    message: string,
    /** For "confirm_account": the account the role reached. For "already_connected": the existing account's name. */
    readonly detail: { reachedAccountId?: string; existingName?: string } = {},
  ) {
    super(message);
    this.name = "CloudConnectionError";
  }
}

/** The provider refused or couldn't be reached after authorization and availability checks passed. */
export class CloudUnavailableError extends Error {
  readonly code = "unavailable";
  constructor(message: string) {
    super(message);
    this.name = "CloudUnavailableError";
  }
}
