/** Windows-first path helpers (app targets Windows). */

export function joinPath(...parts: string[]): string {
  if (parts.length === 0) return "";
  const cleaned = parts.map((p, i) => {
    if (i === 0) return p.replace(/[/\\]+$/, "");
    return p.replace(/^[/\\]+|[/\\]+$/g, "");
  }).filter((p) => p.length > 0);
  return cleaned.join("\\");
}

export function basename(path: string): string {
  const parts = path.replace(/[/\\]+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function dirname(path: string): string {
  const normalized = path.replace(/[/\\]+$/, "");
  const idx = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  if (idx <= 0) return normalized;
  return normalized.slice(0, idx);
}

export function isMarkdownFile(name: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(name);
}
