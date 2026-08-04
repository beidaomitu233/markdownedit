import { Channel, invoke } from "@tauri-apps/api/core";

export interface UpdateMetadata {
  version: string;
  currentVersion: string;
  notes?: string | null;
  date?: string | null;
}

export interface UpdaterConfiguration {
  configured: boolean;
  endpoint: string;
}

export type DownloadEvent =
  | { event: "Started"; data: { contentLength: number | null } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export function getAppVersion(): Promise<string> {
  return invoke<string>("get_app_version");
}

export function getUpdaterConfiguration(): Promise<UpdaterConfiguration> {
  return invoke<UpdaterConfiguration>("get_updater_configuration");
}

export function checkForUpdate(): Promise<UpdateMetadata | null> {
  return invoke<UpdateMetadata | null>("fetch_update");
}

export function installUpdate(onEvent: (event: DownloadEvent) => void): Promise<void> {
  const channel = new Channel<DownloadEvent>();
  channel.onmessage = onEvent;
  return invoke("install_update", { onEvent: channel });
}

export function restartApp(): Promise<void> {
  return invoke("restart_app");
}
