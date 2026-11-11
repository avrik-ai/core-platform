export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { cp } = await import("./console");
    await cp.start();
  }
}
