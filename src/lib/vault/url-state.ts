import { NavSection, UUID_REGEX, VaultFolder } from "./types";

/**
 * Builds the canonical URL pathname for a CloudFace explorer section and optional folder.
 */
export function buildVaultUrl(
  section: NavSection,
  folderId: string | null
): string {
  if (section === "drive") {
    return folderId ? `/drive/${encodeURIComponent(folderId)}` : "/";
  }
  return `/${section}`;
}

/**
 * Parses a URL pathname into a CloudFace section and folderId.
 * When `folders` is provided, validates that the target folder exists and is not trashed.
 */
export function parseVaultUrl(
  pathname: string,
  folders?: VaultFolder[]
): { section: NavSection; folderId: string | null } {
  const clean = pathname.replace(/\/+$/, "") || "/";

  if (clean === "/recent") {
    return { section: "recent", folderId: null };
  }
  if (clean === "/starred") {
    return { section: "starred", folderId: null };
  }
  if (clean === "/trash") {
    return { section: "trash", folderId: null };
  }

  if (clean.startsWith("/drive/")) {
    const rawId = clean.slice("/drive/".length).split("/")[0] ?? "";
    let decodedId = rawId;
    try {
      decodedId = decodeURIComponent(rawId);
    } catch {
      return { section: "drive", folderId: null };
    }

    if (!UUID_REGEX.test(decodedId)) {
      return { section: "drive", folderId: null };
    }

    if (folders) {
      const exists = folders.some((f) => f.id === decodedId && !f.trashed);
      if (!exists) {
        return { section: "drive", folderId: null };
      }
    }

    return { section: "drive", folderId: decodedId };
  }

  return { section: "drive", folderId: null };
}
