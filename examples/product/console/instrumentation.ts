/** Records the console's modules in the registry when the server starts (docs/console.md). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await (await import("./console")).cp.start();
}
