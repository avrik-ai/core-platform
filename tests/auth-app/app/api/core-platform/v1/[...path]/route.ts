// Mounted from the authz object, so the authorization routes it registers are part of this route's bundle
// (docs/authz.md): Next.js builds each route separately.
import { authz } from "../../../../../lib/authz";

export const { GET, POST, PUT, PATCH, DELETE } = authz.auth.apiHandler;
