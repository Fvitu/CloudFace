import fs from "node:fs";
import path from "node:path";

/**
 * Cleans up any orphaned temporary blob files left in CLOUDFACE_TMP_DIR
 * from previous container runs or unexpected terminations.
 */
export async function cleanupTmpDir(): Promise<void> {
  const tmpDir =
    process.env.CLOUDFACE_TMP_DIR || path.join(process.cwd(), "tmp");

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
