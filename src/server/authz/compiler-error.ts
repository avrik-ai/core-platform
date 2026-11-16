/** Thrown when a rule can't be compiled to Cedar (research R5). In its own file so rule-kinds.ts can use it. */
import "server-only";

export class CompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompileError";
  }
}
