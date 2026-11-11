// Imported from the cloud module, so the cloud account routes it registers are part of this route too (docs/cloud.md).
import { directory } from "../../../../../lib/cloud";

export const { GET, POST, PUT, PATCH, DELETE } = directory.auth.apiHandler;
