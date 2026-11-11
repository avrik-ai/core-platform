import { cp } from "./console";

export const proxy = cp.proxy;

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
