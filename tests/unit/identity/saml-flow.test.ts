// @vitest-environment node

import { describe, expect, it } from "vitest";

import { checkFlow, repostPage } from "../../../src/server/identity/sso/saml-flow.ts";

describe("checkFlow", () => {
  it("continues only when the browser's cookie holds this response's relay state", () => {
    expect(checkFlow({ relayState: "abc", started: "abc", again: false })).toBe("continue");
    expect(checkFlow({ relayState: "abc", started: "abc", again: true })).toBe("continue");
  });

  it("asks for the form again when the cookie didn't come, as on the identity provider's cross-site post", () => {
    expect(checkFlow({ relayState: "abc", started: null, again: false })).toBe("post-again");
    expect(checkFlow({ relayState: "abc", started: "other", again: false })).toBe("post-again");
  });

  it("refuses once the form came from the console's own page and the cookie still isn't this flow's", () => {
    expect(checkFlow({ relayState: "abc", started: null, again: true })).toBe("refuse");
    expect(checkFlow({ relayState: "abc", started: "other", again: true })).toBe("refuse");
    expect(checkFlow({ relayState: "abc", started: "ab", again: true })).toBe("refuse");
  });
});

describe("repostPage", () => {
  it("posts the same form to the console, and lets the page do nothing else", async () => {
    const response = repostPage("https://console.example/api/auth/sso/saml2/sp/acs/acme?again=1", {
      SAMLResponse: "PHNhbWw+",
      RelayState: 'state"><script>alert(1)</script>',
    });
    const html = await response.text();
    expect(html).toContain('action="https://console.example/api/auth/sso/saml2/sp/acs/acme?again=1"');
    expect(html).toContain('name="SAMLResponse" value="PHNhbWw+"');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("state&quot;&gt;&lt;script&gt;");
    const policy = response.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([^']+)'/.exec(policy)?.[1];
    expect(nonce).toBeTruthy();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(policy).toContain("default-src 'none'");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
