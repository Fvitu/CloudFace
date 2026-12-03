export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const value = bytes / Math.pow(k, i);
  return `${value >= 10 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${sizes[i]}`;
}

export function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "Ahora mismo";
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24 && date.getDate() === now.getDate()) {
    return `Hoy, ${date.toLocaleTimeString("es-AR", {
      hour: "2-digit",
      minute: "2-digit",
    })}`;
  }
  return date.toLocaleDateString("es-AR", {
    day: "numeric",
    month: "short",
    year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  });
}

export type FileCategory =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "code"
  | "archive"
  | "document"
  | "other";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
  "avif",
  "bmp",
  "ico",
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "webm",
  "mov",
  "mkv",
  "m4v",
  "ogv",
]);

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "weba",
]);

const CODE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "py",
  "json",
  "jsonl",
  "ndjson",
  "md",
  "mdx",
  "markdown",
  "txt",
  "html",
  "css",
  "scss",
  "sass",
  "less",
  "yml",
  "yaml",
  "toml",
  "xml",
  "sql",
  "sh",
  "bash",
  "zsh",
  "fish",
  "bat",
  "cmd",
  "ps1",
  "env",
  "ini",
  "conf",
  "cfg",
  "properties",
  "gitignore",
  "gitattributes",
  "editorconfig",
  "dockerfile",
  "makefile",
  "rs",
  "go",
  "java",
  "kt",
  "kts",
  "swift",
  "dart",
  "c",
  "cpp",
  "h",
  "hpp",
  "php",
  "rb",
  "lua",
  "pl",
  "r",
  "vue",
  "svelte",
  "astro",
  "graphql",
  "gql",
  "prisma",
  "proto",
  "tex",
  "rst",
  "diff",
  "patch",
  "csv",
  "tsv",
  "log",
]);

const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
]);

const ARCHIVE_EXTENSIONS = new Set([
  "zip",
  "tar",
  "gz",
  "tgz",
  "rar",
  "7z",
  "bz2",
  "jar",
  "epub",
]);

const DOC_EXTENSIONS = new Set([
  "doc",
  "docx",
  "xls",
  "xlsx",
  "xlsm",
  "xlsb",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
]);

export function getFileCategory(
  extension: string,
  mimeType: string
): FileCategory {
  const ext = extension.toLowerCase().replace(/^\./, "");
  if (mimeType.startsWith("image/") || IMAGE_EXTENSIONS.has(ext)) {
    return "image";
  }
  if (mimeType.startsWith("video/") || VIDEO_EXTENSIONS.has(ext)) {
    return "video";
  }
  if (mimeType.startsWith("audio/") || AUDIO_EXTENSIONS.has(ext)) {
    return "audio";
  }
  if (mimeType === "application/pdf" || ext === "pdf") {
    return "pdf";
  }
  if (DOC_EXTENSIONS.has(ext)) {
    return "document";
  }
  if (
    CODE_EXTENSIONS.has(ext) ||
    mimeType.startsWith("text/") ||
    TEXT_MIME_TYPES.has(mimeType)
  ) {
    return "code";
  }
  if (ARCHIVE_EXTENSIONS.has(ext)) {
    return "archive";
  }
  return "other";
}

export function isTextEditable(extension: string, mimeType: string): boolean {
  const ext = extension.toLowerCase().replace(/^\./, "");
  if (DOC_EXTENSIONS.has(ext)) return false;
  return (
    CODE_EXTENSIONS.has(ext) ||
    mimeType.startsWith("text/") ||
    TEXT_MIME_TYPES.has(mimeType)
  );
}

export const FOLDER_COLORS = [
  { name: "Zafiro", value: "#3B82F6" },
  { name: "Índigo", value: "#6366F1" },
  { name: "Violeta", value: "#8B5CF6" },
  { name: "Púrpura", value: "#A855F7" },
  { name: "Fucsia", value: "#D946EF" },
  { name: "Rosa", value: "#EC4899" },
  { name: "Coral", value: "#FB7185" },
  { name: "Carmesí", value: "#EF4444" },
  { name: "Naranja", value: "#F97316" },
  { name: "Ámbar", value: "#F59E0B" },
  { name: "Oro", value: "#EAB308" },
  { name: "Lima", value: "#84CC16" },
  { name: "Esmeralda", value: "#10B981" },
  { name: "Turquesa", value: "#14B8A6" },
  { name: "Cian", value: "#06B6D4" },
  { name: "Celeste", value: "#0EA5E9" },
  { name: "Plata", value: "#94A3B8" },
  { name: "Pizarra", value: "#64748B" },
] as const;

export function getPasswordStrength(password: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  color: string;
} {
  if (!password) return { score: 0, label: "Sin contraseña", color: "#475569" };
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
  if (/[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;

  const clamped = Math.min(4, Math.max(1, score)) as 1 | 2 | 3 | 4;
  const map: Record<1 | 2 | 3 | 4, { label: string; color: string }> = {
    1: { label: "Débil", color: "#EF4444" },
    2: { label: "Aceptable", color: "#F59E0B" },
    3: { label: "Segura", color: "#3B82F6" },
    4: { label: "Muy segura", color: "#10B981" },
  };
  return { score: clamped, ...map[clamped] };
}

const PASSWORD_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}|;:,.<>?";

/** Generates a cryptographically random password of the given length. */
export function generateSecurePassword(length = 64): string {
  const charsetLength = PASSWORD_CHARSET.length;
  const maxValid = Math.floor(256 / charsetLength) * charsetLength;
  const result: string[] = [];
  const buf = new Uint8Array(length * 2);

  while (result.length < length) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < length; i++) {
      if (buf[i] < maxValid) {
        result.push(PASSWORD_CHARSET[buf[i] % charsetLength]);
      }
    }
  }
  return result.join("");
}
