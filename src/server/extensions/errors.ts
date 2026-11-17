/**
 * Errors for extensions (feature 012, specs/012-editions-extension-points/contracts/extensions.md). Thrown when a
 * console is built, so a bad extension fails `next build` and the server start.
 */
import "server-only";

export class ExtensionDeclarationError extends Error {
  readonly extension: string;
  readonly problem: string;

  constructor(extension: string, problem: string) {
    super(`extension "${extension}": ${problem}`);
    this.name = "ExtensionDeclarationError";
    this.extension = extension;
    this.problem = problem;
  }
}

/** A secret that can't be decrypted: from another purpose, extension or auth secret, or changed since. */
export class SecretUnreadableError extends Error {
  constructor() {
    super("The secret can't be read; enter it again.");
    this.name = "SecretUnreadableError";
  }
}

/** An extension service used in a way its extension isn't allowed to, such as an undeclared audit action. */
export class ExtensionServiceError extends Error {
  readonly extension: string;

  constructor(extension: string, message: string) {
    super(`extension "${extension}": ${message}`);
    this.name = "ExtensionServiceError";
    this.extension = extension;
  }
}
