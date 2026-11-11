// @vitest-environment node
/** sesMailer (005 task T010): the SES v2 command it sends, and failures surfacing to the caller. */
import { describe, expect, it } from "vitest";

import { sesMailer } from "../../../src/server/directory/ses-mailer.ts";

const message = { to: "ada@example.com", subject: "Join Acme", text: "Hello", html: "<p>Hello</p>" };

describe("sesMailer", () => {
  it("sends one SendEmail command with the sender, recipient, subject and both bodies", async () => {
    const sent: { input: Record<string, unknown> }[] = [];
    const mailer = sesMailer({
      from: "Acme <no-reply@acme.example>",
      configurationSet: "console",
      client: {
        async send(command) {
          sent.push(command as { input: Record<string, unknown> });
          return {};
        },
      },
    });
    await mailer.send(message);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.input).toEqual({
      FromEmailAddress: "Acme <no-reply@acme.example>",
      Destination: { ToAddresses: ["ada@example.com"] },
      Content: {
        Simple: {
          Subject: { Data: "Join Acme", Charset: "UTF-8" },
          Body: { Text: { Data: "Hello", Charset: "UTF-8" }, Html: { Data: "<p>Hello</p>", Charset: "UTF-8" } },
        },
      },
      ConfigurationSetName: "console",
    });
  });

  it("throws when SES refuses, so the caller can record the failure", async () => {
    const mailer = sesMailer({
      from: "no-reply@acme.example",
      client: {
        async send() {
          throw new Error("MessageRejected");
        },
      },
    });
    await expect(mailer.send(message)).rejects.toThrow("MessageRejected");
  });
});
