/** Fails on purpose, so the tests can check an error stays inside the shell's content area (FR-025). */
export default async function Boom(): Promise<never> {
  throw new Error("The testing module's boom page failed on purpose.");
}
