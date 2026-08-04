import type { TabKind } from "./types";

/** Windows-first path helpers. Slash-separated paths are also accepted. */
export function joinPath(...parts: string[]): string {
  if (parts.length === 0) return "";
  const cleaned = parts
    .map((part, index) => {
      if (index === 0) return part.replace(/[/\\]+$/, "");
      return part.replace(/^[/\\]+|[/\\]+$/g, "");
    })
    .filter((part) => part.length > 0);
  return cleaned.join("\\");
}

export function basename(path: string): string {
  const parts = path.replace(/[/\\]+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function dirname(path: string): string {
  const normalized = path.replace(/[/\\]+$/, "");
  const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  if (index <= 0) return normalized;
  return normalized.slice(0, index);
}

export function extension(name: string): string {
  const base = basename(name);
  const index = base.lastIndexOf(".");
  return index > 0 ? base.slice(index + 1).toLowerCase() : "";
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "webg",
  "bmp",
  "svg",
  "ico",
  "avif",
]);

const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "ogg", "ogv", "mov", "m4v", "avi"]);

const TEXT_EXTENSIONS = new Set([
  "md",
  "mdx",
  "markdown",
  "txt",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "jsx",
  "ts",
  "tsx",
  "mjs",
  "cjs",
  "rs",
  "py",
  "java",
  "kt",
  "kts",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "go",
  "php",
  "rb",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "sql",
  "ini",
  "conf",
  "env",
  "log",
  "csv",
]);

export function detectFileKind(name: string): TabKind | "unknown" {
  const ext = extension(name);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (TEXT_EXTENSIONS.has(ext) || !ext) return "text";
  return "unknown";
}

export function isMarkdownFile(name: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(name);
}

export function mimeTypeFor(name: string): string {
  switch (extension(name)) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
    case "webg":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "svg":
      return "image/svg+xml";
    case "ico":
      return "image/x-icon";
    case "avif":
      return "image/avif";
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "ogg":
    case "ogv":
      return "video/ogg";
    case "mov":
      return "video/quicktime";
    case "avi":
      return "video/x-msvideo";
    default:
      return "application/octet-stream";
  }
}
