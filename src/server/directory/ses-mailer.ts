/**
 * sesMailer: feature 003's Mailer, sending through Amazon SES v2 (research R14). `@aws-sdk/client-sesv2` is an optional
 * peer, loaded on the first send, so products that don't use SES never load or install it.
 */
import "server-only";

import type { Mailer, MailMessage } from "../auth/mailer";

/** The part of SESv2Client this mailer uses, so a product can pass its own client. */
export type SesClient = { send(command: unknown): Promise<unknown> };

export type SesMailerOptions = {
  /** The verified sender, such as "Acme <no-reply@acme.example>". */
  from: string;
  /** Used when no client is given. Defaults to the SDK's own region resolution. */
  region?: string;
  /** An SESv2Client, or anything with its `send`. */
  client?: SesClient;
  /** An SES configuration set, for delivery events. */
  configurationSet?: string;
};

type SesModule = {
  SESv2Client: new (config: { region?: string }) => SesClient;
  SendEmailCommand: new (input: unknown) => unknown;
};

let loaded: Promise<SesModule> | undefined;

/** Held in a variable and marked ignored, so bundlers leave it to Node at run time instead of failing the build. */
const SES_PACKAGE = "@aws-sdk/client-sesv2";

async function loadSes(): Promise<SesModule> {
  loaded ??= import(/* webpackIgnore: true */ /* turbopackIgnore: true */ SES_PACKAGE) as Promise<SesModule>;
  try {
    return await loaded;
  } catch (error) {
    loaded = undefined;
    throw new Error("sesMailer needs @aws-sdk/client-sesv2 installed (docs/directory.md).", { cause: error });
  }
}

export function sesMailer(options: SesMailerOptions): Mailer {
  let client: SesClient | undefined = options.client;
  return {
    async send(message: MailMessage) {
      const ses = await loadSes();
      client ??= new ses.SESv2Client(options.region ? { region: options.region } : {});
      await client.send(
        new ses.SendEmailCommand({
          FromEmailAddress: options.from,
          Destination: { ToAddresses: [message.to] },
          Content: {
            Simple: {
              Subject: { Data: message.subject, Charset: "UTF-8" },
              Body: { Text: { Data: message.text, Charset: "UTF-8" }, Html: { Data: message.html, Charset: "UTF-8" } },
            },
          },
          ...(options.configurationSet ? { ConfigurationSetName: options.configurationSet } : {}),
        }),
      );
    },
  };
}
