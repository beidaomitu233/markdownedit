use serde::Serialize;
use std::sync::Mutex;
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const UPDATE_ENDPOINT: &str =
    "https://github.com/beidaomitu233/markdownedit/releases/latest/download/latest.json";
const UPDATER_PUBLIC_KEY: Option<&str> = option_env!("MARKDOWNEDIT_UPDATER_PUBLIC_KEY");

#[derive(Default)]
pub struct PendingUpdate(pub Mutex<Option<Update>>);

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started { content_length: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Progress { chunk_length: usize },
    Finished,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    version: String,
    current_version: String,
}

#[derive(Serialize)]
pub struct UpdaterConfiguration {
    configured: bool,
    endpoint: &'static str,
}

#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub fn get_updater_configuration() -> UpdaterConfiguration {
    UpdaterConfiguration {
        configured: public_key().is_some(),
        endpoint: UPDATE_ENDPOINT,
    }
}

#[tauri::command]
pub async fn fetch_update(
    app: AppHandle,
    pending_update: State<'_, PendingUpdate>,
) -> Result<Option<UpdateMetadata>, String> {
    let public_key = public_key().ok_or_else(|| {
        "未配置更新公钥。请按 docs/UPDATER.md 设置 MARKDOWNEDIT_UPDATER_PUBLIC_KEY 后重新构建。"
            .to_string()
    })?;
    let endpoint = UPDATE_ENDPOINT
        .parse()
        .map_err(|error| format!("Invalid updater endpoint: {error}"))?;

    let update = app
        .updater_builder()
        .pubkey(public_key)
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())?;

    let metadata = update.as_ref().map(|available| UpdateMetadata {
        version: available.version.clone(),
        current_version: available.current_version.clone(),
    });

    let mut pending = pending_update
        .0
        .lock()
        .map_err(|_| "Updater state lock is poisoned".to_string())?;
    *pending = update;

    Ok(metadata)
}

#[tauri::command]
pub async fn install_update(
    pending_update: State<'_, PendingUpdate>,
    on_event: Channel<DownloadEvent>,
) -> Result<(), String> {
    let update = {
        let mut pending = pending_update
            .0
            .lock()
            .map_err(|_| "Updater state lock is poisoned".to_string())?;
        pending
            .take()
            .ok_or_else(|| "没有待安装的更新，请先检查更新。".to_string())?
    };

    let progress_channel = on_event.clone();
    let finished_channel = on_event;
    let mut started = false;

    update
        .download_and_install(
            move |chunk_length, content_length| {
                if !started {
                    let _ = progress_channel.send(DownloadEvent::Started { content_length });
                    started = true;
                }
                let _ = progress_channel.send(DownloadEvent::Progress { chunk_length });
            },
            move || {
                let _ = finished_channel.send(DownloadEvent::Finished);
            },
        )
        .await
        .map_err(|error| error.to_string())?;

    Ok(())
}

#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart();
}

fn public_key() -> Option<&'static str> {
    UPDATER_PUBLIC_KEY
        .map(str::trim)
        .filter(|value| !value.is_empty())
}
