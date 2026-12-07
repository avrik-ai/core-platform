import "server-only";

import { EXTENSION_ID } from "../declaration";

/** A SCIM connection as the provisioning API and `managed_by` name it: `identity:<token id>`. */
export const connectionOf = (tokenId: string) => `${EXTENSION_ID}:${tokenId}`;
