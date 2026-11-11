import { cp } from "./console";

export const proxy = cp.proxy;

// Next.js reads this statically, so it's a literal: every path except Next's own assets.
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
