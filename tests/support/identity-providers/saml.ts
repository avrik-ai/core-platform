/**
 * A local SAML identity provider for the browser tests: `samlify`, with a key and certificate made by `openssl` when it
 * starts, so none is in the repository. Its sign-in page asks for an email and signs a response for it, with no
 * password: it stands in for a real identity provider and must never face the internet.
 *
 * - GET /metadata: the identity provider's metadata, for a SAML connection.
 * - GET /sso: the redirect binding. It reads the service provider's metadata from the request's issuer, which is the
 *   console's metadata address, and shows the sign-in page.
 * - POST /sso: signs the response and posts it to the console's assertion consumer service.
 *
 * Environment: PORT (3199), HOST (127.0.0.1), PUBLIC_URL (http://HOST:PORT; the address the browser uses).
 *
 * Usage: node tests/support/identity-providers/saml.ts
 */
import * as samlify from "samlify";

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = Number(process.env.PORT ?? 3199);
const host = process.env.HOST ?? "127.0.0.1";
const publicUrl = (process.env.PUBLIC_URL ?? `http://${host}:${port}`).replace(/\/$/, "");
const REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";

samlify.setSchemaValidator({ validate: async () => "skipped" });

// The key and certificate are read once, so their directory goes at once.
const keys = mkdtempSync(join(tmpdir(), "core-platform-saml-idp-"));
let privateKey: string;
let signingCert: string;
try {
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30", "-subj", "/CN=core-platform-test-idp"],
      ...["-keyout", join(keys, "key.pem"), "-out", join(keys, "cert.pem")],
    ],
    { stdio: "ignore" },
  );
  privateKey = readFileSync(join(keys, "key.pem"), "utf8");
  signingCert = readFileSync(join(keys, "cert.pem"), "utf8");
} finally {
  rmSync(keys, { recursive: true, force: true });
}
const idp = samlify.IdentityProvider({
  entityID: `${publicUrl}/metadata`,
  privateKey,
  signingCert,
  singleSignOnService: [{ Binding: REDIRECT, Location: `${publicUrl}/sso` }],
  isAssertionEncrypted: false,
  wantAuthnRequestsSigned: false,
});

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

function page(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local SAML sign-in</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 28rem; margin: 4rem auto;">${body}</body></html>`);
}

/** The service provider that sent the request, from the metadata at its issuer address (the console's). */
async function serviceProvider(query: Record<string, string | undefined>) {
  const request = samlify.Utility.inflateString(query.SAMLRequest ?? "");
  const issuer = /<(?:\w+:)?Issuer[^>]*>([^<]+)<\/(?:\w+:)?Issuer>/.exec(request)?.[1]?.trim();
  if (!issuer?.startsWith("http")) throw new Error("The request names no service provider metadata address.");
  const metadata = await (await fetch(issuer)).text();
  return samlify.ServiceProvider({ metadata });
}

async function readForm(request: IncomingMessage): Promise<Record<string, string | undefined>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", publicUrl);
  if (request.method === "GET" && url.pathname === "/metadata") {
    response.writeHead(200, { "content-type": "application/xml" });
    response.end(idp.getMetadata());
    return;
  }
  if (url.pathname === "/healthz") {
    response.writeHead(200).end("ok");
    return;
  }
  if (request.method === "GET" && url.pathname === "/sso") {
    const query = Object.fromEntries(url.searchParams);
    await serviceProvider(query);
    const hidden = Object.entries(query)
      .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
      .join("");
    page(
      response,
      200,
      `<h1>Local SAML sign-in</h1><p>Tests only: anyone can sign in as any email.</p>
<form method="post" action="/sso">${hidden}
<label for="email">Email</label><br><input id="email" name="email" type="email" required autofocus style="width: 100%">
<p><button type="submit">Sign in</button></p></form>`,
    );
    return;
  }
  if (request.method === "POST" && url.pathname === "/sso") {
    const form = await readForm(request);
    const sp = await serviceProvider(form);
    const { extract } = await idp.parseLoginRequest(sp, "redirect", {
      query: { SAMLRequest: form.SAMLRequest, ...(form.RelayState ? { RelayState: form.RelayState } : {}) },
    });
    const { context, entityEndpoint } = (await idp.createLoginResponse(sp, { extract }, "post", {
      email: (form.email ?? "").trim().toLowerCase(),
    })) as { context: string; entityEndpoint: string };
    page(
      response,
      200,
      `<p>Signing you in…</p><form id="respond" method="post" action="${escapeHtml(entityEndpoint)}">
<input type="hidden" name="SAMLResponse" value="${escapeHtml(context)}">
<input type="hidden" name="RelayState" value="${escapeHtml(form.RelayState ?? "")}">
<noscript><button type="submit">Continue</button></noscript></form>
<script>document.getElementById("respond").submit();</script>`,
    );
    return;
  }
  page(response, 404, "<p>Not found.</p>");
}

const server = createServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    page(response, 400, `<p>${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`);
  });
});
server.listen(port, host, () => console.log(`saml: ${publicUrl}/metadata, listening on ${host}:${port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.close(() => process.exit(0)));
