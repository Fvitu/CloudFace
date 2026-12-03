import JSZip from "jszip";

export const DEFAULT_MAX_ZIP_ENTRIES = 5_000;
export const DEFAULT_MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024; // 50 MiB
export const DEFAULT_MAX_ZIP_TOTAL_BYTES = 150 * 1024 * 1024; // 150 MiB
export const DEFAULT_MAX_ZIP_RATIO = 200;

export interface SafeZipOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxCompressionRatio?: number;
  rejectPathTraversal?: boolean;
}

export function isSafeZipEntryName(name: string): boolean {
  if (!name || name.startsWith("/") || name.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(name)) return false;
  const parts = name.split(/[/\\]/);
  return !parts.some((p) => p === "..");
}

interface JsZipInternalFile {
  _data?: {
    compressedSize?: number;
    uncompressedSize?: number;
  };
}

/**
 * Loads a ZIP archive with strict entry-count, path-traversal, declared-size,
 * and compression-ratio bounds to defend against decompression bombs.
 */
export async function safeLoadZip(
  bytes: Uint8Array,
  options?: SafeZipOptions
): Promise<JSZip> {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const maxEntryBytes = options?.maxEntryBytes ?? DEFAULT_MAX_ZIP_ENTRY_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_ZIP_TOTAL_BYTES;
  const maxRatio = options?.maxCompressionRatio ?? DEFAULT_MAX_ZIP_RATIO;
  const rejectTraversal = options?.rejectPathTraversal ?? true;

  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);

  if (entries.length > maxEntries) {
    throw new Error(
      `El archivo comprimido excede el límite de ${maxEntries} entradas (${entries.length}).`
    );
  }

  let declaredTotalBytes = 0;
  for (const entry of entries) {
    if (rejectTraversal && !isSafeZipEntryName(entry.name)) {
      throw new Error(`Ruta insegura detectada dentro del archivo: ${entry.name}`);
    }
    if (entry.dir) continue;

    const internal = entry as unknown as JsZipInternalFile;
    const uncompressed = internal._data?.uncompressedSize;
    const compressed = internal._data?.compressedSize;

    if (typeof uncompressed === "number" && uncompressed >= 0) {
      if (uncompressed > maxEntryBytes) {
        throw new Error(
          `Una entrada del archivo (${entry.name}) supera el límite de tamaño descomprimido.`
        );
      }
      declaredTotalBytes += uncompressed;
      if (declaredTotalBytes > maxTotalBytes) {
        throw new Error(
          "El tamaño total descomprimido del archivo supera el límite permitido."
        );
      }
      if (
        typeof compressed === "number" &&
        compressed > 0 &&
        uncompressed > 1024 * 1024 &&
        uncompressed / compressed > maxRatio
      ) {
        throw new Error(
          `Ratio de compresión sospechoso detectado en ${entry.name}.`
        );
      }
    }
  }

  return zip;
}

/**
 * Safely reads a single entry from a JSZip instance as Uint8Array, enforcing
 * actual decompressed byte limits even if the ZIP central directory lied.
 */
export async function safeReadZipEntryBytes(
  entry: JSZip.JSZipObject,
  maxBytes = DEFAULT_MAX_ZIP_ENTRY_BYTES
): Promise<Uint8Array> {
  const data = await entry.async("uint8array");
  if (data.byteLength > maxBytes) {
    throw new Error(
      `La entrada ${entry.name} excede el máximo de ${Math.round(maxBytes / (1024 * 1024))} MiB al descomprimirse.`
    );
  }
  return data;
}

export async function safeReadZipEntryText(
  entry: JSZip.JSZipObject,
  maxBytes = DEFAULT_MAX_ZIP_ENTRY_BYTES
): Promise<string> {
  const data = await safeReadZipEntryBytes(entry, maxBytes);
  return new TextDecoder().decode(data);
}
