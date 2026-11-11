/** Records the console's modules in the registry when the server starts (feature 007, research R12). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { cp } = await import("./console");
    await cp.start();
  }
}
