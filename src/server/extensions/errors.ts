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
