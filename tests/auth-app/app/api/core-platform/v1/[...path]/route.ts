// Mounted from the directory object, so the authorization and directory routes it registers are part of this
// route's bundle (docs/authz.md, docs/directory.md): Next.js builds each route separately.
import { directory } from "../../../../../lib/directory";

export const { GET, POST, PUT, PATCH, DELETE } = directory.auth.apiHandler;
