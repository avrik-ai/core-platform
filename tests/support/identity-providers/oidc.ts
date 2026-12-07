/**
 * A local OIDC identity provider for the browser tests: `oauth2-mock-server`, with a key pair made when it starts. It
 * signs in whoever the console names in `login_hint` (the email typed on the sign-in screen), or OIDC_DEFAULT_EMAIL,
 * with no password: it stands in for a real identity provider and must never face the internet.
 *
 * Environment: PORT (3198), HOST (127.0.0.1), ISSUER (http://HOST:PORT; the address both the browser and the console
 * use), OIDC_DEFAULT_EMAIL (ada@example.test).
 *
 * Usage: node tests/support/identity-providers/oidc.ts
 */
import { OAuth2Server } from "oauth2-mock-server";

const port = Number(process.env.PORT ?? 3198);
const host = process.env.HOST ?? "127.0.0.1";
const issuer = process.env.ISSUER ?? `http://${host}:${port}`;
const fallback = process.env.OIDC_DEFAULT_EMAIL ?? "ada@example.test";

/** The email each authorization code was issued for. */
const emails = new Map<string, string>();

const claims = (email: string) => ({
  sub: `dev-${email}`,
  email,
  email_verified: true,
  name: email.split("@")[0]?.replace(/^./, (first) => first.toUpperCase()) ?? email,
});

const server = new OAuth2Server();
await server.issuer.keys.generate("RS256");
server.issuer.url = issuer;

server.service.on("beforeAuthorizeRedirect", ({ url }: { url: URL }, request: { url?: string }) => {
  const code = url.searchParams.get("code");
  const hint = new URL(request.url ?? "/", issuer).searchParams.get("login_hint");
  if (code) emails.set(code, hint?.trim().toLowerCase() || fallback);
});

server.service.on(
  "beforeTokenSigning",
  (token: { payload: Record<string, unknown> }, request: { body?: { code?: string } }) => {
    const code = request.body?.code ?? "";
    Object.assign(token.payload, claims(emails.get(code) ?? fallback));
  },
);

server.service.on(
  "beforeUserinfo",
  (response: { body: Record<string, unknown> }, request: { headers: Record<string, string | undefined> }) => {
    // The access token is a JWT this server signed, carrying the email from beforeTokenSigning.
    const token = request.headers.authorization?.replace(/^Bearer /i, "") ?? "";
    let email = fallback;
    try {
      const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as {
        email?: string;
      };
      email = payload.email ?? fallback;
    } catch {
      // Not one of ours: the fallback person.
    }
    Object.assign(response.body, claims(email));
  },
);

await server.start(port, host);
console.log(`oidc: issuer ${issuer}, listening on ${host}:${port}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void server.stop().then(() => process.exit(0)));
}
