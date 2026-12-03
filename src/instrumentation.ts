/**
 * Cleans up any orphaned temporary blob files left in CLOUDFACE_TMP_DIR
 * from previous container runs or unexpected terminations.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const fs = await import("node:fs");
  const path = await import("node:path");
  const tmpDir =
    process.env.CLOUDFACE_TMP_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "tmp");

  try {
    await fs.promises.mkdir(tmpDir, { recursive: true });
    const entries = await fs.promises.readdir(/*turbopackIgnore: true*/ tmpDir);
    await Promise.all(
      entries.map((entry) =>
        fs.promises.rm(path.join(/*turbopackIgnore: true*/ tmpDir, entry), {
          recursive: true,
          force: true,
        })
      )
    );
  } catch {
    // Best-effort cleanup on server startup
  }
}
