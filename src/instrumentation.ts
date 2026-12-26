export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  try {
    const { wakeResidents } = await import("./lib/server/resident-worker");
    const check = () => wakeResidents().catch(error => console.error("Cannot wake agent worker", error));
    // If the previous process died just before boot its lease can still
    // look live. Continue checking even when no browser is polling.
    if (process.env.DECK_MANAGED_WORKER !== "1") setInterval(check, 30_000).unref();
    await check();
  } catch (error) {
    console.error("Could not resume persistent agents on startup", error);
  }
}
