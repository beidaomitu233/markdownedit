import { invoke } from "@tauri-apps/api/core";
import type { FileEntry, PathInfo, SearchResult } from "./types";

export async function readDir(path: string, depth?: number): Promise<FileEntry[]> {
  return invoke<FileEntry[]>("read_dir", { path, depth });
}

export async function readFile(path: string): Promise<string> {
  return invoke<string>("read_file", { path });
}

export async function readBinaryFile(path: string): Promise<number[]> {
  return invoke<number[]>("read_binary_file", { path });
}

export async function getPathInfo(path: string): Promise<PathInfo> {
  return invoke<PathInfo>("get_path_info", { path });
}

export async function writeFile(path: string, content: string): Promise<void> {
  return invoke("write_file", { path, content });
}

export async function createFile(path: string): Promise<FileEntry> {
  return invoke<FileEntry>("create_file", { path });
}

export async function createDir(path: string): Promise<FileEntry> {
  return invoke<FileEntry>("create_dir", { path });
}

export async function renameEntry(oldPath: string, newPath: string): Promise<void> {
  return invoke("rename_entry", { oldPath, newPath });
}

export async function deleteEntry(path: string): Promise<void> {
  return invoke("delete_entry", { path });
}

export async function searchInFiles(
  dir: string,
  query: string,
  filePattern?: string,
  maxResults?: number
): Promise<SearchResult[]> {
  return invoke<SearchResult[]>("search_in_files", {
    dir,
    query,
    filePattern,
    maxResults,
  });
}

export async function watchDirectory(path: string): Promise<void> {
  return invoke("watch_directory", { path });
}

export async function unwatchDirectory(path: string): Promise<void> {
  return invoke("unwatch_directory", { path });
}

/** Re-load children for every expanded directory so the tree stays in sync. */
export async function loadTreeWithExpanded(
  rootPath: string,
  expandedDirs: Set<string>
): Promise<FileEntry[]> {
  const rootEntries = await readDir(rootPath, 1);
  return enrichExpanded(rootEntries, expandedDirs);
}

async function enrichExpanded(
  entries: FileEntry[],
  expandedDirs: Set<string>
): Promise<FileEntry[]> {
  const result: FileEntry[] = [];
  for (const entry of entries) {
    if (entry.is_dir && expandedDirs.has(entry.path)) {
      try {
        const children = await readDir(entry.path, 1);
        const enriched = await enrichExpanded(children, expandedDirs);
        result.push({ ...entry, children: enriched });
      } catch {
        result.push(entry);
      }
    } else {
      result.push(entry);
    }
  }
  return result;
}
