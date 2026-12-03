/**
 * Server instrumentation hook.
 * Delegates Node.js-only startup cleanup to a separate module so Edge Runtime
 * analysis does not flag Node.js APIs.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { cleanupTmpDir } = await import("./lib/server/tmp-cleanup");
    await cleanupTmpDir();
  }
}
