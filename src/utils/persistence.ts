import type { AppPreferences, RecentEntry } from "./types";

const RECENT_KEY = "markdown-edit-recent";
const SESSION_KEY = "markdown-edit-session";
const PREFERENCES_KEY = "markdown-edit-preferences";

export const DEFAULT_PREFERENCES: AppPreferences = {
  defaultOpenTarget: "file",
  restoreSession: true,
  autoSave: false,
  wordWrap: true,
  fontSize: 14,
};

export interface SessionData {
  rootPath?: string;
  openPaths: string[];
  activePath: string | null;
}

export function loadRecent(): RecentEntry[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
}

export function saveRecent(entries: RecentEntry[]): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify(entries.slice(0, 12)));
}

export function loadSession(): SessionData | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

export function saveSession(rootPath: string, openPaths: string[], activePath: string | null): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ rootPath, openPaths, activePath }));
}

export function loadPreferences(): AppPreferences {
  try {
    const stored = JSON.parse(
      localStorage.getItem(PREFERENCES_KEY) || "null"
    ) as Partial<AppPreferences> | null;
    return { ...DEFAULT_PREFERENCES, ...stored };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(preferences: AppPreferences): void {
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
}
