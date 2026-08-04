export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  children?: FileEntry[] | null;
}

export interface PathInfo {
  is_dir: boolean;
  is_file: boolean;
  size: number;
}

export interface SearchResult {
  file_path: string;
  file_name: string;
  line_number: number;
  line_content: string;
  match_start: number;
  match_end: number;
}

export type TabKind = "text" | "image" | "video" | "unsupported";

export interface OpenTab {
  path: string;
  name: string;
  content: string;
  isDirty: boolean;
  kind: TabKind;
  mediaUrl?: string;
  mimeType?: string;
  errorMessage?: string;
}

export interface RecentEntry {
  path: string;
  name: string;
  isDir: boolean;
  openedAt: number;
}

export type CreateKind = "file" | "dir";

export interface CreatingState {
  parentPath: string;
  kind: CreateKind;
}

export interface AppPreferences {
  defaultOpenTarget: "file" | "folder";
  restoreSession: boolean;
  autoSave: boolean;
  wordWrap: boolean;
  fontSize: number;
}
