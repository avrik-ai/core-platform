import { authz } from "../../../../../lib/authz";

export const { GET, POST, PUT, PATCH, DELETE } = authz.auth.apiHandler;
